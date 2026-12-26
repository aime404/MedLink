const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');

const VALID_GRANULARITIES = new Set(['daily', 'weekly', 'monthly']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parsePositiveIntFilter(val, label) {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(400, `${label} must be a positive integer.`, 'VALIDATION_ERROR');
  }
  return n;
}

function validateAndNormalizeFilters({
  from = null,
  to = null,
  granularity = 'daily',
  facilityId = null,
  facilityIds = null,
  departmentId = null,
  allowedDepartmentIds = null,
} = {}) {
  const cleanFrom = from ? String(from).trim() : null;
  const cleanTo = to ? String(to).trim() : null;
  if (cleanFrom && !DATE_RE.test(cleanFrom)) {
    throw new AppError(400, 'from must be a valid YYYY-MM-DD date.', 'VALIDATION_ERROR');
  }
  if (cleanTo && !DATE_RE.test(cleanTo)) {
    throw new AppError(400, 'to must be a valid YYYY-MM-DD date.', 'VALIDATION_ERROR');
  }
  if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
    throw new AppError(400, 'from date cannot be after to date.', 'VALIDATION_ERROR');
  }
  const cleanGranularity = granularity ? String(granularity).trim().toLowerCase() : 'daily';
  if (!VALID_GRANULARITIES.has(cleanGranularity)) {
    throw new AppError(400, 'granularity must be one of daily, weekly, monthly.', 'VALIDATION_ERROR');
  }
  const cleanFacilityId = parsePositiveIntFilter(facilityId, 'facility_id');
  const cleanFacilityIds = Array.isArray(facilityIds) ? facilityIds.map(Number) : (cleanFacilityId ? [cleanFacilityId] : null);
  const cleanDepartmentId = parsePositiveIntFilter(departmentId, 'department_id');

  let effectiveDepartmentIds = null;
  if (Array.isArray(allowedDepartmentIds)) {
    if (cleanDepartmentId !== null) {
      if (!allowedDepartmentIds.includes(cleanDepartmentId)) {
        throw new AppError(403, 'You are not assigned to the requested department.', 'FORBIDDEN');
      }
      effectiveDepartmentIds = [cleanDepartmentId];
    } else {
      effectiveDepartmentIds = allowedDepartmentIds;
    }
  } else if (cleanDepartmentId !== null) {
    effectiveDepartmentIds = [cleanDepartmentId];
  }

  return {
    from: cleanFrom,
    to: cleanTo,
    granularity: cleanGranularity,
    facilityId: cleanFacilityId,
    facilityIds: cleanFacilityIds,
    departmentId: cleanDepartmentId,
    departmentIds: effectiveDepartmentIds,
  };
}

function buildWhere({ from, to, facilityId, facilityIds = null, departmentIds }, { dateCol, facilityCol = null, deptCol = null } = {}) {
  const clauses = ['1=1'];
  const params = [];
  if (from && dateCol) {
    clauses.push(`DATE(${dateCol}) >= ?`);
    params.push(from);
  }
  if (to && dateCol) {
    clauses.push(`DATE(${dateCol}) <= ?`);
    params.push(to);
  }
  if (Array.isArray(facilityIds) && facilityCol) {
    if (facilityIds.length === 0) {
      clauses.push('1=0');
    } else {
      clauses.push(`${facilityCol} IN (${facilityIds.map(() => '?').join(', ')})`);
      params.push(...facilityIds);
    }
  } else if (facilityId && facilityCol) {
    clauses.push(`${facilityCol} = ?`);
    params.push(facilityId);
  }
  if (Array.isArray(departmentIds) && deptCol) {
    if (departmentIds.length === 0) {
      clauses.push('1=0');
    } else {
      clauses.push(`${deptCol} IN (${departmentIds.map(() => '?').join(', ')})`);
      params.push(...departmentIds);
    }
  }
  return { sql: clauses.join(' AND '), params };
}

function periodExpr(col, granularity) {
  if (granularity === 'weekly') return `DATE_FORMAT(DATE_SUB(DATE(${col}), INTERVAL WEEKDAY(${col}) DAY), '%Y-%m-%d')`;
  if (granularity === 'monthly') return `DATE_FORMAT(${col}, '%Y-%m')`;
  return `DATE_FORMAT(${col}, '%Y-%m-%d')`;
}

function durationMetric(row, avgKey, countKey) {
  const sampleSize = Number(row?.[countKey] || 0);
  const avgMinutes = sampleSize > 0 && row?.[avgKey] !== null && row?.[avgKey] !== undefined
    ? Number(row[avgKey])
    : null;
  return {
    avg_minutes: avgMinutes,
    sample_size: sampleSize,
    insufficient_data: sampleSize === 0,
  };
}

async function getUserAssignedDepartments(userId) {
  const [saRows] = await pool.execute(
    `SELECT DISTINCT department_id
     FROM staff_assignments
     WHERE user_id = ? AND is_active = 1 AND department_id IS NOT NULL`,
    [userId]
  );
  const [urRows] = await pool.execute(
    `SELECT DISTINCT department_id
     FROM user_roles
     WHERE user_id = ? AND is_active = 1 AND department_id IS NOT NULL
       AND (starts_at IS NULL OR starts_at <= NOW())
       AND (expires_at IS NULL OR expires_at > NOW())`,
    [userId]
  );
  return Array.from(new Set([...saRows, ...urRows].map((r) => Number(r.department_id)).filter((id) => id > 0)));
}

async function getManagementOverview(rawFilters = {}) {
  const filters = validateAndNormalizeFilters(rawFilters);

  const patWhere = buildWhere(filters, { dateCol: 'p.created_at', facilityCol: 'p.registered_facility_id' });
  const [[patRow]] = await pool.execute(
    `SELECT COUNT(*) AS new_patients_registered FROM patients p WHERE ${patWhere.sql}`,
    patWhere.params
  );

  // Visit arrivals (department scope via latest visit_queues when departmentIds is set)
  const visitDeptJoin = Array.isArray(filters.departmentIds)
    ? 'LEFT JOIN visit_queues vq_scope ON vq_scope.visit_id = v.id'
    : '';
  const visitWhere = buildWhere(filters, {
    dateCol: 'v.created_at',
    facilityCol: 'v.facility_id',
    deptCol: Array.isArray(filters.departmentIds) ? 'vq_scope.department_id' : null,
  });
  const [[visitRow]] = await pool.execute(
    `SELECT
       COUNT(DISTINCT v.id) AS total_visits,
       COUNT(DISTINCT CASE WHEN v.visit_type = 'OPD' THEN v.id END) AS opd_visits,
       COUNT(DISTINCT CASE WHEN v.visit_type = 'IPD' THEN v.id END) AS ipd_visits,
       COUNT(DISTINCT CASE WHEN v.visit_type = 'EMERGENCY' THEN v.id END) AS emergency_visits,
       COUNT(DISTINCT CASE WHEN vq.visit_source = 'appointment' THEN v.id END) AS appointment_visits,
       COUNT(DISTINCT CASE WHEN vq.visit_source = 'walk_in' OR vq.visit_source IS NULL THEN v.id END) AS walk_in_visits
     FROM visits v
     LEFT JOIN visit_queues vq ON vq.visit_id = v.id
     ${visitDeptJoin}
     WHERE ${visitWhere.sql}`,
    visitWhere.params
  );

  const pExpr = periodExpr('v.created_at', filters.granularity);
  const [trendVisitRows] = await pool.execute(
    `SELECT
       ${pExpr} AS period,
       COUNT(DISTINCT v.id) AS total_visits,
       COUNT(DISTINCT CASE WHEN v.visit_type = 'OPD' THEN v.id END) AS opd_visits,
       COUNT(DISTINCT CASE WHEN v.visit_type = 'IPD' THEN v.id END) AS ipd_visits,
       COUNT(DISTINCT CASE WHEN v.visit_type = 'EMERGENCY' THEN v.id END) AS emergency_visits
     FROM visits v
     ${visitDeptJoin}
     WHERE ${visitWhere.sql}
     GROUP BY period
     ORDER BY period ASC`,
    visitWhere.params
  );

  // Queue distribution & wait times
  const qWhere = buildWhere(filters, {
    dateCol: 'vq.created_at',
    facilityCol: 'v.facility_id',
    deptCol: 'vq.department_id',
  });
  const [[qRow]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN vq.queue_status = 'waiting_reception' THEN 1 ELSE 0 END) AS waiting_reception,
       SUM(CASE WHEN vq.queue_status = 'checked_in' THEN 1 ELSE 0 END) AS checked_in,
       SUM(CASE WHEN vq.queue_status = 'waiting_triage' THEN 1 ELSE 0 END) AS waiting_triage,
       SUM(CASE WHEN vq.queue_status = 'in_triage' THEN 1 ELSE 0 END) AS in_triage,
       SUM(CASE WHEN vq.queue_status = 'awaiting_doctor' THEN 1 ELSE 0 END) AS awaiting_doctor,
       SUM(CASE WHEN vq.queue_status = 'in_consultation' THEN 1 ELSE 0 END) AS in_consultation,
       SUM(CASE WHEN vq.queue_status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN vq.queue_status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       ROUND(AVG(CASE WHEN vq.checked_in_at IS NOT NULL AND vq.triage_started_at IS NOT NULL AND vq.triage_started_at >= vq.checked_in_at
         THEN TIMESTAMPDIFF(MINUTE, vq.checked_in_at, vq.triage_started_at) END), 1) AS avg_rec_to_triage,
       COUNT(CASE WHEN vq.checked_in_at IS NOT NULL AND vq.triage_started_at IS NOT NULL AND vq.triage_started_at >= vq.checked_in_at THEN 1 END) AS cnt_rec_to_triage,
       ROUND(AVG(CASE WHEN vq.triaged_at IS NOT NULL AND vq.received_by_doctor_at IS NOT NULL AND vq.received_by_doctor_at >= vq.triaged_at
         THEN TIMESTAMPDIFF(MINUTE, vq.triaged_at, vq.received_by_doctor_at) END), 1) AS avg_triage_to_doc,
       COUNT(CASE WHEN vq.triaged_at IS NOT NULL AND vq.received_by_doctor_at IS NOT NULL AND vq.received_by_doctor_at >= vq.triaged_at THEN 1 END) AS cnt_triage_to_doc
     FROM visit_queues vq
     JOIN visits v ON v.id = vq.visit_id
     WHERE ${qWhere.sql}`,
    qWhere.params
  );

  // Doctor consultation duration
  const conDeptJoin = Array.isArray(filters.departmentIds)
    ? 'LEFT JOIN visit_queues vq ON vq.visit_id = c.visit_id'
    : '';
  const conWhere = buildWhere(filters, {
    dateCol: 'c.created_at',
    facilityCol: 'v.facility_id',
    deptCol: Array.isArray(filters.departmentIds) ? 'vq.department_id' : null,
  });
  const [[conRow]] = await pool.execute(
    `SELECT
       ROUND(AVG(CASE WHEN c.received_at IS NOT NULL AND c.finalized_at IS NOT NULL AND c.finalized_at >= c.received_at
         THEN TIMESTAMPDIFF(MINUTE, c.received_at, c.finalized_at) END), 1) AS avg_doc_con,
       COUNT(CASE WHEN c.received_at IS NOT NULL AND c.finalized_at IS NOT NULL AND c.finalized_at >= c.received_at THEN 1 END) AS cnt_doc_con
     FROM consultations c
     JOIN visits v ON v.id = c.visit_id
     ${conDeptJoin}
     WHERE ${conWhere.sql}`,
    conWhere.params
  );

  // Admissions, discharges, transfers, ALOS
  const admWhere = buildWhere(filters, {
    dateCol: 'a.admitted_at',
    facilityCol: 'a.facility_id',
    deptCol: Array.isArray(filters.departmentIds) ? 'w.department_id' : null,
  });
  const [[admRow]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN a.status = 'admitted' THEN 1 ELSE 0 END) AS active_admissions,
       COUNT(*) AS admissions_in_period,
       SUM(CASE WHEN a.status = 'discharged' THEN 1 ELSE 0 END) AS discharges_in_period,
       ROUND(AVG(CASE WHEN a.admitted_at IS NOT NULL AND a.discharged_at IS NOT NULL AND a.discharged_at >= a.admitted_at
         THEN TIMESTAMPDIFF(MINUTE, a.admitted_at, a.discharged_at) / 60.0 END), 1) AS avg_los_hours,
       COUNT(CASE WHEN a.admitted_at IS NOT NULL AND a.discharged_at IS NOT NULL AND a.discharged_at >= a.admitted_at THEN 1 END) AS cnt_los
     FROM admissions a
     LEFT JOIN beds b ON b.id = a.bed_id
     LEFT JOIN wards w ON w.id = b.ward_id
     WHERE ${admWhere.sql}`,
    admWhere.params
  );

  const trWhere = buildWhere(filters, {
    dateCol: 'bt.transferred_at',
    facilityCol: 'a.facility_id',
    deptCol: Array.isArray(filters.departmentIds) ? 'w.department_id' : null,
  });
  const [[trRow]] = await pool.execute(
    `SELECT COUNT(*) AS bed_transfers_in_period
     FROM bed_transfers bt
     JOIN admissions a ON a.id = bt.admission_id
     LEFT JOIN beds b ON b.id = bt.to_bed_id
     LEFT JOIN wards w ON w.id = b.ward_id
     WHERE ${trWhere.sql}`,
    trWhere.params
  );

  // Pending diagnostic backlog (live backlog, optionally scoped by facility/department)
  const diagWhere = buildWhere(filters, {
    dateCol: 'so.created_at',
    facilityCol: 'so.facility_id',
    deptCol: 's.department_id',
  });
  const [[diagRow]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN s.service_type = 'lab' AND so.status IN ('ordered','paid') AND so.workflow_stage NOT IN ('released','cancelled','not_performed') THEN 1 ELSE 0 END) AS lab_pending,
       SUM(CASE WHEN s.service_type = 'imaging' AND so.status IN ('ordered','paid') AND so.workflow_stage NOT IN ('released','cancelled','not_performed') THEN 1 ELSE 0 END) AS imaging_pending
     FROM service_orders so
     JOIN services s ON s.id = so.service_id
     WHERE ${diagWhere.sql}`,
    diagWhere.params
  );

  const waitTimes = {
    reception_to_triage: durationMetric(qRow, 'avg_rec_to_triage', 'cnt_rec_to_triage'),
    triage_to_doctor: durationMetric(qRow, 'avg_triage_to_doc', 'cnt_triage_to_doc'),
    doctor_consultation: durationMetric(conRow, 'avg_doc_con', 'cnt_doc_con'),
  };

  const queues = {
    waiting_reception: Number(qRow?.waiting_reception || 0),
    checked_in: Number(qRow?.checked_in || 0),
    waiting_triage: Number(qRow?.waiting_triage || 0),
    in_triage: Number(qRow?.in_triage || 0),
    awaiting_doctor: Number(qRow?.awaiting_doctor || 0),
    in_consultation: Number(qRow?.in_consultation || 0),
    completed: Number(qRow?.completed || 0),
    cancelled: Number(qRow?.cancelled || 0),
  };
  queues.active_waiting_total =
    queues.waiting_reception +
    queues.checked_in +
    queues.waiting_triage +
    queues.in_triage +
    queues.awaiting_doctor +
    queues.in_consultation;

  const bottlenecks = [];
  const stagePairs = [
    ['Reception', queues.waiting_reception + queues.checked_in],
    ['Triage', queues.waiting_triage + queues.in_triage],
    ['Doctor Queue', queues.awaiting_doctor],
    ['Consultation', queues.in_consultation],
  ].sort((a, b) => b[1] - a[1]);
  if (stagePairs[0][1] > 0) {
    bottlenecks.push({
      area: 'Patient Queue',
      indicator: `${stagePairs[0][0]} has the highest active queue (${stagePairs[0][1]} patient(s))`,
      severity: stagePairs[0][1] >= 10 ? 'high' : 'medium',
      value: stagePairs[0][1],
    });
  }
  const waitPairs = [
    ['Reception -> Triage', waitTimes.reception_to_triage],
    ['Triage -> Doctor', waitTimes.triage_to_doctor],
    ['Doctor Consultation', waitTimes.doctor_consultation],
  ].filter(([, m]) => !m.insufficient_data);
  if (waitPairs.length > 0) {
    waitPairs.sort((a, b) => b[1].avg_minutes - a[1].avg_minutes);
    bottlenecks.push({
      area: 'Wait Time',
      indicator: `${waitPairs[0][0]} averages ${waitPairs[0][1].avg_minutes} min (n=${waitPairs[0][1].sample_size})`,
      severity: waitPairs[0][1].avg_minutes >= 45 ? 'high' : 'info',
      value: waitPairs[0][1].avg_minutes,
    });
  }
  const labPending = Number(diagRow?.lab_pending || 0);
  const imgPending = Number(diagRow?.imaging_pending || 0);
  if (labPending + imgPending > 0) {
    bottlenecks.push({
      area: 'Diagnostics Backlog',
      indicator: `${labPending} pending Lab and ${imgPending} pending Imaging orders`,
      severity: labPending + imgPending >= 15 ? 'high' : 'medium',
      value: labPending + imgPending,
    });
  }

  return {
    filters,
    arrivals: {
      new_patients_registered: Number(patRow?.new_patients_registered || 0),
      total_visits: Number(visitRow?.total_visits || 0),
      opd_visits: Number(visitRow?.opd_visits || 0),
      ipd_visits: Number(visitRow?.ipd_visits || 0),
      emergency_visits: Number(visitRow?.emergency_visits || 0),
      walk_in_visits: Number(visitRow?.walk_in_visits || 0),
      appointment_visits: Number(visitRow?.appointment_visits || 0),
    },
    trends: trendVisitRows.map((r) => ({
      period: r.period,
      total_visits: Number(r.total_visits || 0),
      opd_visits: Number(r.opd_visits || 0),
      ipd_visits: Number(r.ipd_visits || 0),
      emergency_visits: Number(r.emergency_visits || 0),
    })),
    queues,
    wait_times: waitTimes,
    inpatient: {
      active_admissions: Number(admRow?.active_admissions || 0),
      admissions_in_period: Number(admRow?.admissions_in_period || 0),
      discharges_in_period: Number(admRow?.discharges_in_period || 0),
      bed_transfers_in_period: Number(trRow?.bed_transfers_in_period || 0),
      avg_length_of_stay: {
        avg_hours: Number(admRow?.cnt_los || 0) > 0 && admRow?.avg_los_hours !== null ? Number(admRow.avg_los_hours) : null,
        sample_size: Number(admRow?.cnt_los || 0),
        insufficient_data: Number(admRow?.cnt_los || 0) === 0,
      },
    },
    diagnostics_backlog: {
      lab_pending: labPending,
      imaging_pending: imgPending,
      total_pending: labPending + imgPending,
    },
    bottlenecks,
    data_quality_notes: [
      'Waiting-time and length-of-stay averages exclude records with null or invalid negative timestamps and report exact sample sizes.',
      'Queue status counts use the canonical visit_queues enum including awaiting_doctor.',
    ],
  };
}

async function getDepartmentPerformance(rawFilters = {}) {
  const filters = validateAndNormalizeFilters(rawFilters);

  const deptWhere = buildWhere(filters, {
    facilityCol: 'd.facility_id',
    deptCol: 'd.id',
  });
  const soDateClause = [];
  const soDateParams = [];
  if (filters.from) { soDateClause.push('DATE(so.created_at) >= ?'); soDateParams.push(filters.from); }
  if (filters.to) { soDateClause.push('DATE(so.created_at) <= ?'); soDateParams.push(filters.to); }
  if (filters.facilityId) { soDateClause.push('so.facility_id = ?'); soDateParams.push(filters.facilityId); }
  const soExtraSql = soDateClause.length ? `AND ${soDateClause.join(' AND ')}` : '';

  const [deptRows] = await pool.execute(
    `SELECT
       d.id AS department_id,
       d.name AS department_name,
       d.type AS department_type,
       COUNT(DISTINCT so.id) AS service_orders_total,
       COUNT(DISTINCT CASE WHEN so.status = 'done' OR so.workflow_stage = 'released' THEN so.id END) AS service_orders_completed,
       COUNT(DISTINCT CASE WHEN so.status IN ('ordered','paid') AND so.workflow_stage NOT IN ('released','cancelled','not_performed') THEN so.id END) AS service_orders_pending
     FROM departments d
     LEFT JOIN services s ON s.department_id = d.id
     LEFT JOIN service_orders so ON so.service_id = s.id ${soExtraSql}
     WHERE d.is_active = 1 AND ${deptWhere.sql}
     GROUP BY d.id, d.name, d.type
     ORDER BY service_orders_total DESC, d.name ASC`,
    [...soDateParams, ...deptWhere.params]
  );

  const diagWhere = buildWhere(filters, {
    dateCol: 'so.created_at',
    facilityCol: 'so.facility_id',
    deptCol: 's.department_id',
  });

  // Lab metrics & TAT
  const [[labRow]] = await pool.execute(
    `SELECT
       COUNT(DISTINCT so.id) AS total_orders,
       COUNT(DISTINCT CASE WHEN so.status IN ('ordered','paid') AND so.workflow_stage NOT IN ('released','cancelled','not_performed') THEN so.id END) AS pending_orders,
       COUNT(DISTINCT CASE WHEN so.status = 'done' OR so.workflow_stage = 'released' THEN so.id END) AS completed_orders,
       COUNT(DISTINCT CASE WHEN ls.collection_status = 'rejected' THEN ls.id END) AS rejected_specimens,
       ROUND(AVG(CASE WHEN so.created_at IS NOT NULL AND ls.collected_at IS NOT NULL AND ls.collected_at >= so.created_at
         THEN TIMESTAMPDIFF(MINUTE, so.created_at, ls.collected_at) END), 1) AS avg_collect,
       COUNT(CASE WHEN so.created_at IS NOT NULL AND ls.collected_at IS NOT NULL AND ls.collected_at >= so.created_at THEN 1 END) AS cnt_collect,
       ROUND(AVG(CASE WHEN ls.collected_at IS NOT NULL AND dr.entered_at IS NOT NULL AND dr.entered_at >= ls.collected_at
         THEN TIMESTAMPDIFF(MINUTE, ls.collected_at, dr.entered_at) END), 1) AS avg_process,
       COUNT(CASE WHEN ls.collected_at IS NOT NULL AND dr.entered_at IS NOT NULL AND dr.entered_at >= ls.collected_at THEN 1 END) AS cnt_process,
       ROUND(AVG(CASE WHEN so.created_at IS NOT NULL AND dr.released_at IS NOT NULL AND dr.released_at >= so.created_at
         THEN TIMESTAMPDIFF(MINUTE, so.created_at, dr.released_at) END), 1) AS avg_total,
       COUNT(CASE WHEN so.created_at IS NOT NULL AND dr.released_at IS NOT NULL AND dr.released_at >= so.created_at THEN 1 END) AS cnt_total,
       ROUND(AVG(CASE WHEN dr.critical_notified_at IS NOT NULL AND dr.critical_acknowledged_at IS NOT NULL AND dr.critical_acknowledged_at >= dr.critical_notified_at
         THEN TIMESTAMPDIFF(MINUTE, dr.critical_notified_at, dr.critical_acknowledged_at) END), 1) AS avg_crit_ack,
       COUNT(CASE WHEN dr.critical_notified_at IS NOT NULL AND dr.critical_acknowledged_at IS NOT NULL AND dr.critical_acknowledged_at >= dr.critical_notified_at THEN 1 END) AS cnt_crit_ack
     FROM service_orders so
     JOIN services s ON s.id = so.service_id AND s.service_type = 'lab'
     LEFT JOIN lab_specimens ls ON ls.service_order_id = so.id
     LEFT JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     WHERE ${diagWhere.sql}`,
    diagWhere.params
  );

  // Imaging metrics & TAT
  const [[imgRow]] = await pool.execute(
    `SELECT
       COUNT(DISTINCT so.id) AS total_orders,
       COUNT(DISTINCT CASE WHEN so.status IN ('ordered','paid') AND so.workflow_stage NOT IN ('released','cancelled','not_performed') THEN so.id END) AS pending_orders,
       COUNT(DISTINCT CASE WHEN so.status = 'done' OR so.workflow_stage = 'released' THEN so.id END) AS completed_orders,
       ROUND(AVG(CASE WHEN so.created_at IS NOT NULL AND dr.exam_started_at IS NOT NULL AND dr.exam_started_at >= so.created_at
         THEN TIMESTAMPDIFF(MINUTE, so.created_at, dr.exam_started_at) END), 1) AS avg_start,
       COUNT(CASE WHEN so.created_at IS NOT NULL AND dr.exam_started_at IS NOT NULL AND dr.exam_started_at >= so.created_at THEN 1 END) AS cnt_start,
       ROUND(AVG(CASE WHEN dr.exam_started_at IS NOT NULL AND dr.exam_completed_at IS NOT NULL AND dr.exam_completed_at >= dr.exam_started_at
         THEN TIMESTAMPDIFF(MINUTE, dr.exam_started_at, dr.exam_completed_at) END), 1) AS avg_exam,
       COUNT(CASE WHEN dr.exam_started_at IS NOT NULL AND dr.exam_completed_at IS NOT NULL AND dr.exam_completed_at >= dr.exam_started_at THEN 1 END) AS cnt_exam,
       ROUND(AVG(CASE WHEN so.created_at IS NOT NULL AND dr.released_at IS NOT NULL AND dr.released_at >= so.created_at
         THEN TIMESTAMPDIFF(MINUTE, so.created_at, dr.released_at) END), 1) AS avg_total,
       COUNT(CASE WHEN so.created_at IS NOT NULL AND dr.released_at IS NOT NULL AND dr.released_at >= so.created_at THEN 1 END) AS cnt_total
     FROM service_orders so
     JOIN services s ON s.id = so.service_id AND s.service_type = 'imaging'
     LEFT JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     WHERE ${diagWhere.sql}`,
    diagWhere.params
  );

  // Pharmacy metrics
  const rxWhere = buildWhere(filters, {
    dateCol: 'pr.created_at',
    facilityCol: 'pr.facility_id',
    deptCol: Array.isArray(filters.departmentIds) ? 'vq.department_id' : null,
  });
  const rxDeptJoin = Array.isArray(filters.departmentIds) ? 'LEFT JOIN visit_queues vq ON vq.visit_id = pr.visit_id' : '';
  const [[rxRow]] = await pool.execute(
    `SELECT
       COUNT(DISTINCT pr.id) AS prescriptions_total,
       COUNT(DISTINCT CASE WHEN pr.status = 'dispensed' THEN pr.id END) AS prescriptions_dispensed,
       COUNT(DISTINCT CASE WHEN pr.status = 'partially_dispensed' THEN pr.id END) AS prescriptions_partial,
       COUNT(DISTINCT CASE WHEN pr.status = 'cancelled' THEN pr.id END) AS prescriptions_cancelled
     FROM prescriptions pr
     ${rxDeptJoin}
     WHERE ${rxWhere.sql}`,
    rxWhere.params
  );

  const dispWhere = buildWhere(filters, {
    dateCol: 'pd.dispensed_at',
    facilityCol: 'pd.facility_id',
    deptCol: Array.isArray(filters.departmentIds) ? 'vq.department_id' : null,
  });
  const dispDeptJoin = Array.isArray(filters.departmentIds) ? 'LEFT JOIN visit_queues vq ON vq.visit_id = pd.visit_id' : '';
  const [[dispRow]] = await pool.execute(
    `SELECT
       COUNT(DISTINCT CASE WHEN pd.status = 'recorded' THEN pd.id END) AS dispensations_recorded,
       COUNT(DISTINCT CASE WHEN pd.status = 'reversed' THEN pd.id END) AS dispensations_reversed,
       ROUND(AVG(CASE WHEN pr.created_at IS NOT NULL AND pd.dispensed_at IS NOT NULL AND pd.dispensed_at >= pr.created_at AND pd.status = 'recorded'
         THEN TIMESTAMPDIFF(MINUTE, pr.created_at, pd.dispensed_at) END), 1) AS avg_disp_tat,
       COUNT(CASE WHEN pr.created_at IS NOT NULL AND pd.dispensed_at IS NOT NULL AND pd.dispensed_at >= pr.created_at AND pd.status = 'recorded' THEN 1 END) AS cnt_disp_tat
     FROM prescription_dispensations pd
     JOIN prescriptions pr ON pr.id = pd.prescription_id
     ${dispDeptJoin}
     WHERE ${dispWhere.sql}`,
    dispWhere.params
  );

  const [[stockSummary]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN is_active = 1 AND stock_qty <= COALESCE(reorder_level, 10) THEN 1 ELSE 0 END) AS low_stock_count,
       SUM(CASE WHEN is_active = 1 AND expiry_date IS NOT NULL AND expiry_date >= CURDATE() AND expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) AS expiring_soon_count,
       SUM(CASE WHEN is_active = 1 AND expiry_date IS NOT NULL AND expiry_date < CURDATE() THEN 1 ELSE 0 END) AS expired_count
     FROM drugs`
  );

  const rxTotal = Number(rxRow?.prescriptions_total || 0);
  const rxPartial = Number(rxRow?.prescriptions_partial || 0);
  const dispRec = Number(dispRow?.dispensations_recorded || 0);
  const dispRev = Number(dispRow?.dispensations_reversed || 0);

  return {
    filters,
    departments: deptRows.map((r) => {
      const total = Number(r.service_orders_total || 0);
      const comp = Number(r.service_orders_completed || 0);
      return {
        department_id: Number(r.department_id),
        department_name: r.department_name,
        department_type: r.department_type,
        service_orders_total: total,
        service_orders_completed: comp,
        service_orders_pending: Number(r.service_orders_pending || 0),
        completion_rate_pct: total > 0 ? Number(((comp / total) * 100).toFixed(1)) : null,
      };
    }),
    laboratory: {
      total_orders: Number(labRow?.total_orders || 0),
      pending_orders: Number(labRow?.pending_orders || 0),
      completed_orders: Number(labRow?.completed_orders || 0),
      rejected_specimens: Number(labRow?.rejected_specimens || 0),
      specimen_collection_tat: durationMetric(labRow, 'avg_collect', 'cnt_collect'),
      lab_processing_tat: durationMetric(labRow, 'avg_process', 'cnt_process'),
      total_lab_tat: durationMetric(labRow, 'avg_total', 'cnt_total'),
      critical_ack_lag: durationMetric(labRow, 'avg_crit_ack', 'cnt_crit_ack'),
    },
    imaging: {
      total_orders: Number(imgRow?.total_orders || 0),
      pending_orders: Number(imgRow?.pending_orders || 0),
      completed_orders: Number(imgRow?.completed_orders || 0),
      exam_start_tat: durationMetric(imgRow, 'avg_start', 'cnt_start'),
      exam_duration_tat: durationMetric(imgRow, 'avg_exam', 'cnt_exam'),
      total_imaging_tat: durationMetric(imgRow, 'avg_total', 'cnt_total'),
    },
    pharmacy: {
      prescriptions_total: rxTotal,
      prescriptions_dispensed: Number(rxRow?.prescriptions_dispensed || 0),
      prescriptions_partial: rxPartial,
      prescriptions_cancelled: Number(rxRow?.prescriptions_cancelled || 0),
      dispensations_recorded: dispRec,
      dispensations_reversed: dispRev,
      partial_dispense_rate_pct: rxTotal > 0 ? Number(((rxPartial / rxTotal) * 100).toFixed(1)) : null,
      reversal_rate_pct: (dispRec + dispRev) > 0 ? Number(((dispRev / (dispRec + dispRev)) * 100).toFixed(1)) : null,
      dispensing_tat: durationMetric(dispRow, 'avg_disp_tat', 'cnt_disp_tat'),
      low_stock_count: Number(stockSummary?.low_stock_count || 0),
      expiring_soon_count: Number(stockSummary?.expiring_soon_count || 0),
      expired_count: Number(stockSummary?.expired_count || 0),
    },
  };
}

async function getStaffWorkload(rawFilters = {}) {
  const filters = validateAndNormalizeFilters(rawFilters);

  const conDate = buildWhere(filters, { dateCol: 'c.created_at', facilityCol: 'v.facility_id' });
  const deptSql = Array.isArray(filters.departmentIds)
    ? (filters.departmentIds.length === 0
      ? 'AND 1=0'
      : `AND EXISTS (SELECT 1 FROM visit_queues vq WHERE vq.visit_id = c.visit_id AND vq.department_id IN (${filters.departmentIds.map(() => '?').join(', ')}))`)
    : '';
  const deptParams = Array.isArray(filters.departmentIds) ? filters.departmentIds : [];

  const [doctorRows] = await pool.execute(
    `SELECT
       u.id AS user_id,
       u.full_name,
       COUNT(DISTINCT c.id) AS consultations_total,
       COUNT(DISTINCT CASE WHEN c.status = 'finalized' THEN c.id END) AS consultations_finalized,
       COUNT(DISTINCT CASE WHEN c.status = 'draft' THEN c.id END) AS consultations_draft,
       (SELECT COUNT(*) FROM visit_queues vq2 WHERE vq2.assigned_doctor_id = u.id AND vq2.queue_status IN ('awaiting_doctor','in_consultation')) AS active_queue_assigned
     FROM consultations c
     JOIN users u ON u.id = c.doctor_id
     JOIN visits v ON v.id = c.visit_id
     WHERE ${conDate.sql} ${deptSql}
     GROUP BY u.id, u.full_name
     ORDER BY consultations_total DESC, u.full_name ASC`,
    [...conDate.params, ...deptParams]
  );

  // Nurses (triage + nursing_assessments + MAR)
  const trDate = buildWhere(filters, { dateCol: 't.created_at', facilityCol: 'v.facility_id', deptCol: 't.referred_department_id' });
  const [triageRows] = await pool.execute(
    `SELECT u.id AS user_id, u.full_name, COUNT(*) AS triage_recorded
     FROM triage t
     JOIN users u ON u.id = t.nurse_id
     JOIN visits v ON v.id = t.visit_id
     WHERE ${trDate.sql}
     GROUP BY u.id, u.full_name`,
    trDate.params
  );
  const naDate = buildWhere(filters, { dateCol: 'na.assessed_at', facilityCol: 'v.facility_id' });
  const [naRows] = await pool.execute(
    `SELECT u.id AS user_id, u.full_name, COUNT(*) AS nursing_assessments_recorded
     FROM nursing_assessments na
     JOIN users u ON u.id = na.assessed_by
     JOIN visits v ON v.id = na.visit_id
     WHERE ${naDate.sql}
     GROUP BY u.id, u.full_name`,
    naDate.params
  );
  const marDate = buildWhere(filters, { dateCol: 'ma.administered_at', facilityCol: 'v.facility_id' });
  const [marRows] = await pool.execute(
    `SELECT u.id AS user_id, u.full_name,
       COUNT(*) AS mar_total,
       SUM(CASE WHEN ma.administration_status = 'administered' THEN 1 ELSE 0 END) AS mar_administered
     FROM medication_administrations ma
     JOIN users u ON u.id = ma.administered_by
     JOIN visits v ON v.id = ma.visit_id
     WHERE ${marDate.sql}
     GROUP BY u.id, u.full_name`,
    marDate.params
  );

  const nurseMap = new Map();
  const ensureNurse = (id, name) => {
    if (!nurseMap.has(id)) {
      nurseMap.set(id, { user_id: Number(id), full_name: name, triage_recorded: 0, nursing_assessments_recorded: 0, mar_administered: 0, mar_total: 0 });
    }
    return nurseMap.get(id);
  };
  for (const r of triageRows) ensureNurse(r.user_id, r.full_name).triage_recorded = Number(r.triage_recorded || 0);
  for (const r of naRows) ensureNurse(r.user_id, r.full_name).nursing_assessments_recorded = Number(r.nursing_assessments_recorded || 0);
  for (const r of marRows) {
    const n = ensureNurse(r.user_id, r.full_name);
    n.mar_total = Number(r.mar_total || 0);
    n.mar_administered = Number(r.mar_administered || 0);
  }

  // Lab & Imaging staff activity
  const diagWhere = buildWhere(filters, { dateCol: 'so.created_at', facilityCol: 'so.facility_id', deptCol: 's.department_id' });
  const [labTechRows] = await pool.execute(
    `SELECT u.id AS user_id, u.full_name,
       COUNT(DISTINCT CASE WHEN ls.collected_by = u.id THEN ls.id END) AS specimens_collected,
       COUNT(DISTINCT CASE WHEN dr.entered_by = u.id THEN dr.id END) AS results_entered,
       COUNT(DISTINCT CASE WHEN dr.verified_by = u.id THEN dr.id END) AS results_verified,
       COUNT(DISTINCT CASE WHEN dr.released_by = u.id THEN dr.id END) AS results_released
     FROM service_orders so
     JOIN services s ON s.id = so.service_id AND s.service_type = 'lab'
     LEFT JOIN lab_specimens ls ON ls.service_order_id = so.id
     LEFT JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     JOIN users u ON u.id IN (ls.collected_by, dr.entered_by, dr.verified_by, dr.released_by)
     WHERE ${diagWhere.sql}
     GROUP BY u.id, u.full_name
     ORDER BY results_released DESC, u.full_name ASC`,
    diagWhere.params
  );

  const [imgStaffRows] = await pool.execute(
    `SELECT u.id AS user_id, u.full_name,
       COUNT(DISTINCT CASE WHEN dr.exam_completed_by = u.id THEN dr.id END) AS exams_completed,
       COUNT(DISTINCT CASE WHEN dr.entered_by = u.id THEN dr.id END) AS reports_entered,
       COUNT(DISTINCT CASE WHEN dr.verified_by = u.id THEN dr.id END) AS reports_verified,
       COUNT(DISTINCT CASE WHEN dr.released_by = u.id THEN dr.id END) AS reports_released
     FROM service_orders so
     JOIN services s ON s.id = so.service_id AND s.service_type = 'imaging'
     JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     JOIN users u ON u.id IN (dr.exam_completed_by, dr.entered_by, dr.verified_by, dr.released_by)
     WHERE ${diagWhere.sql}
     GROUP BY u.id, u.full_name
     ORDER BY reports_released DESC, u.full_name ASC`,
    diagWhere.params
  );

  const dispWhere = buildWhere(filters, { dateCol: 'pd.dispensed_at', facilityCol: 'pd.facility_id' });
  const [pharmRows] = await pool.execute(
    `SELECT u.id AS user_id, u.full_name,
       COUNT(CASE WHEN pd.status = 'recorded' THEN 1 END) AS dispensations_recorded,
       COALESCE(SUM(CASE WHEN pd.status = 'recorded' THEN pd.quantity_dispensed ELSE 0 END), 0) AS quantity_dispensed,
       COUNT(CASE WHEN pd.status = 'reversed' THEN 1 END) AS dispensations_reversed
     FROM prescription_dispensations pd
     JOIN users u ON u.id = pd.dispensed_by
     WHERE ${dispWhere.sql}
     GROUP BY u.id, u.full_name
     ORDER BY dispensations_recorded DESC`,
    dispWhere.params
  );

  // Scheduled shift coverage (capacity templates only, NOT attendance)
  const schWhere = buildWhere(filters, { facilityCol: 'd.facility_id', deptCol: 'ss.department_id' });
  const [schRows] = await pool.execute(
    `SELECT
       d.id AS department_id,
       d.name AS department_name,
       ss.shift_name,
       COUNT(DISTINCT ss.user_id) AS scheduled_staff_count,
       COUNT(*) AS scheduled_slots_count
     FROM staff_schedules ss
     JOIN departments d ON d.id = ss.department_id
     WHERE ss.is_active = 1 AND ${schWhere.sql}
     GROUP BY d.id, d.name, ss.shift_name
     ORDER BY d.name ASC, ss.shift_name ASC`,
    schWhere.params
  );

  return {
    filters,
    doctors: doctorRows.map((r) => ({
      user_id: Number(r.user_id),
      full_name: r.full_name,
      consultations_total: Number(r.consultations_total || 0),
      consultations_finalized: Number(r.consultations_finalized || 0),
      consultations_draft: Number(r.consultations_draft || 0),
      active_queue_assigned: Number(r.active_queue_assigned || 0),
    })),
    nurses: Array.from(nurseMap.values()),
    lab_technicians: labTechRows.map((r) => ({
      user_id: Number(r.user_id),
      full_name: r.full_name,
      specimens_collected: Number(r.specimens_collected || 0),
      results_entered: Number(r.results_entered || 0),
      results_verified: Number(r.results_verified || 0),
      results_released: Number(r.results_released || 0),
    })),
    imaging_staff: imgStaffRows.map((r) => ({
      user_id: Number(r.user_id),
      full_name: r.full_name,
      exams_completed: Number(r.exams_completed || 0),
      reports_entered: Number(r.reports_entered || 0),
      reports_verified: Number(r.reports_verified || 0),
      reports_released: Number(r.reports_released || 0),
    })),
    pharmacists: pharmRows.map((r) => ({
      user_id: Number(r.user_id),
      full_name: r.full_name,
      dispensations_recorded: Number(r.dispensations_recorded || 0),
      quantity_dispensed: Number(r.quantity_dispensed || 0),
      dispensations_reversed: Number(r.dispensations_reversed || 0),
    })),
    scheduled_coverage: {
      total_active_slots: schRows.reduce((s, r) => s + Number(r.scheduled_slots_count || 0), 0),
      by_department_shift: schRows.map((r) => ({
        department_id: Number(r.department_id),
        department_name: r.department_name,
        shift_name: r.shift_name,
        scheduled_staff_count: Number(r.scheduled_staff_count || 0),
        scheduled_slots_count: Number(r.scheduled_slots_count || 0),
      })),
      attendance_data_available: false,
      note: 'Weekly scheduled shift templates (staff_schedules) reflect planned capacity only and do not represent actual clock-in attendance or hours worked.',
    },
  };
}

async function getResourceUtilization(rawFilters = {}) {
  const filters = validateAndNormalizeFilters(rawFilters);

  const wardWhere = buildWhere(filters, { facilityCol: 'w.facility_id', deptCol: 'w.department_id' });
  const [wardRows] = await pool.execute(
    `SELECT
       w.id AS ward_id,
       w.ward_name,
       w.ward_type,
       d.name AS department_name,
       COUNT(b.id) AS total_beds,
       SUM(CASE WHEN b.status = 'available' THEN 1 ELSE 0 END) AS available_beds,
       SUM(CASE WHEN b.status = 'occupied' THEN 1 ELSE 0 END) AS occupied_beds,
       SUM(CASE WHEN b.status = 'reserved' THEN 1 ELSE 0 END) AS reserved_beds,
       SUM(CASE WHEN b.status = 'maintenance' THEN 1 ELSE 0 END) AS maintenance_beds,
       SUM(CASE WHEN b.status = 'cleaning' THEN 1 ELSE 0 END) AS cleaning_beds
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     LEFT JOIN beds b ON b.ward_id = w.id
     WHERE w.is_active = 1 AND ${wardWhere.sql}
     GROUP BY w.id, w.ward_name, w.ward_type, d.name
     ORDER BY w.ward_name ASC`,
    wardWhere.params
  );

  const wards = wardRows.map((r) => {
    const total = Number(r.total_beds || 0);
    const occupied = Number(r.occupied_beds || 0);
    return {
      ward_id: Number(r.ward_id),
      ward_name: r.ward_name,
      ward_type: r.ward_type,
      department_name: r.department_name || null,
      total_beds: total,
      available_beds: Number(r.available_beds || 0),
      occupied_beds: occupied,
      reserved_beds: Number(r.reserved_beds || 0),
      maintenance_beds: Number(r.maintenance_beds || 0),
      cleaning_beds: Number(r.cleaning_beds || 0),
      occupancy_rate_pct: total > 0 ? Number(((occupied / total) * 100).toFixed(1)) : null,
    };
  });

  const bedsSummary = wards.reduce(
    (acc, w) => {
      acc.total_beds += w.total_beds;
      acc.available_beds += w.available_beds;
      acc.occupied_beds += w.occupied_beds;
      acc.reserved_beds += w.reserved_beds;
      acc.maintenance_beds += w.maintenance_beds;
      acc.cleaning_beds += w.cleaning_beds;
      return acc;
    },
    { total_beds: 0, available_beds: 0, occupied_beds: 0, reserved_beds: 0, maintenance_beds: 0, cleaning_beds: 0, occupancy_rate_pct: null }
  );
  bedsSummary.occupancy_rate_pct = bedsSummary.total_beds > 0
    ? Number(((bedsSummary.occupied_beds / bedsSummary.total_beds) * 100).toFixed(1))
    : null;

  const locWhere = buildWhere(filters, { facilityCol: 'fl.facility_id', deptCol: 'fl.department_id' });
  const [locRows] = await pool.execute(
    `SELECT
       fl.id, fl.location_code, fl.name, fl.location_type, fl.operational_status,
       fl.capacity, fl.equipment_ref, fl.equipment_verified, d.name AS department_name
     FROM facility_locations fl
     LEFT JOIN departments d ON d.id = fl.department_id
     WHERE ${locWhere.sql}
     ORDER BY fl.location_type ASC, fl.name ASC`,
    locWhere.params
  );

  const [drugRows] = await pool.execute(
    `SELECT
       id, code, name, unit, stock_qty, reorder_level, expiry_date, is_active,
       CASE
         WHEN stock_qty <= 0 THEN 'out_of_stock'
         WHEN stock_qty <= COALESCE(reorder_level, 10) THEN 'low_stock'
         ELSE 'ok'
       END AS stock_status,
       CASE
         WHEN expiry_date IS NULL THEN 'no_expiry'
         WHEN expiry_date < CURDATE() THEN 'expired'
         WHEN expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) THEN 'expiring_soon'
         ELSE 'valid'
       END AS expiry_status
     FROM drugs
     WHERE is_active = 1
     ORDER BY (stock_qty <= COALESCE(reorder_level, 10)) DESC, expiry_date ASC, name ASC`
  );

  const alerts = drugRows.filter((d) => d.stock_status !== 'ok' || d.expiry_status === 'expired' || d.expiry_status === 'expiring_soon');

  return {
    filters,
    beds_summary: bedsSummary,
    wards,
    rooms_and_equipment: {
      total_locations: locRows.length,
      active_locations: locRows.filter((l) => l.operational_status === 'active').length,
      inactive_locations: locRows.filter((l) => l.operational_status !== 'active').length,
      equipment_verified_count: locRows.filter((l) => Number(l.equipment_verified) === 1).length,
      equipment_unverified_count: locRows.filter((l) => Number(l.equipment_verified) !== 1).length,
      locations: locRows.map((l) => ({
        id: Number(l.id),
        location_code: l.location_code,
        name: l.name,
        location_type: l.location_type,
        department_name: l.department_name || null,
        operational_status: l.operational_status,
        capacity: l.capacity !== null ? Number(l.capacity) : null,
        equipment_ref: l.equipment_ref || null,
        equipment_verified: Number(l.equipment_verified) === 1,
      })),
    },
    pharmacy_stock: {
      total_active_drugs: drugRows.length,
      low_stock_count: drugRows.filter((d) => d.stock_status === 'low_stock').length,
      out_of_stock_count: drugRows.filter((d) => d.stock_status === 'out_of_stock').length,
      expiring_within_30_days_count: drugRows.filter((d) => d.expiry_status === 'expiring_soon').length,
      expired_count: drugRows.filter((d) => d.expiry_status === 'expired').length,
      alerts: alerts.map((d) => ({
        id: Number(d.id),
        code: d.code,
        name: d.name,
        unit: d.unit,
        stock_qty: Number(d.stock_qty || 0),
        reorder_level: d.reorder_level !== null ? Number(d.reorder_level) : 10,
        expiry_date: d.expiry_date,
        stock_status: d.stock_status,
        expiry_status: d.expiry_status,
      })),
    },
    limitations_note: 'Equipment operating hours and maintenance downtime logs are not recorded in the current schema; readiness reflects configured operational_status and equipment_verified flags.',
  };
}

function escapeCsvCell(val) {
  let s = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

async function exportOperationalSummary(rawFilters = {}) {
  const [overview, departments, resources] = await Promise.all([
    getManagementOverview(rawFilters),
    getDepartmentPerformance(rawFilters),
    getResourceUtilization(rawFilters),
  ]);

  const rows = [
    ['Section', 'Metric', 'Value', 'Sample Size / Detail'],
    ['Patient Flow', 'New Patients Registered', overview.arrivals.new_patients_registered, ''],
    ['Patient Flow', 'Total Visits', overview.arrivals.total_visits, `OPD=${overview.arrivals.opd_visits}; IPD=${overview.arrivals.ipd_visits}; EMERGENCY=${overview.arrivals.emergency_visits}`],
    ['Patient Flow', 'Walk-in vs Appointment Visits', `${overview.arrivals.walk_in_visits} / ${overview.arrivals.appointment_visits}`, ''],
    ['Patient Flow', 'Active Waiting Queue (incl. awaiting_doctor)', overview.queues.active_waiting_total, `awaiting_doctor=${overview.queues.awaiting_doctor}`],
    ['Wait Times', 'Reception -> Triage (avg min)', overview.wait_times.reception_to_triage.avg_minutes ?? 'Insufficient data', `n=${overview.wait_times.reception_to_triage.sample_size}`],
    ['Wait Times', 'Triage -> Doctor (avg min)', overview.wait_times.triage_to_doctor.avg_minutes ?? 'Insufficient data', `n=${overview.wait_times.triage_to_doctor.sample_size}`],
    ['Wait Times', 'Doctor Consultation (avg min)', overview.wait_times.doctor_consultation.avg_minutes ?? 'Insufficient data', `n=${overview.wait_times.doctor_consultation.sample_size}`],
    ['Inpatient', 'Active Admissions / Discharges / Transfers', `${overview.inpatient.active_admissions} / ${overview.inpatient.discharges_in_period} / ${overview.inpatient.bed_transfers_in_period}`, `ALOS_hours=${overview.inpatient.avg_length_of_stay.avg_hours ?? 'Insufficient data'} (n=${overview.inpatient.avg_length_of_stay.sample_size})`],
    ['Diagnostics', 'Lab Total / Pending / Completed', `${departments.laboratory.total_orders} / ${departments.laboratory.pending_orders} / ${departments.laboratory.completed_orders}`, `Total TAT=${departments.laboratory.total_lab_tat.avg_minutes ?? 'Insufficient data'} min (n=${departments.laboratory.total_lab_tat.sample_size})`],
    ['Diagnostics', 'Imaging Total / Pending / Completed', `${departments.imaging.total_orders} / ${departments.imaging.pending_orders} / ${departments.imaging.completed_orders}`, `Total TAT=${departments.imaging.total_imaging_tat.avg_minutes ?? 'Insufficient data'} min (n=${departments.imaging.total_imaging_tat.sample_size})`],
    ['Pharmacy', 'Prescriptions / Dispensations / Reversals', `${departments.pharmacy.prescriptions_total} / ${departments.pharmacy.dispensations_recorded} / ${departments.pharmacy.dispensations_reversed}`, `Dispense TAT=${departments.pharmacy.dispensing_tat.avg_minutes ?? 'Insufficient data'} min (n=${departments.pharmacy.dispensing_tat.sample_size})`],
    ['Resources', 'Beds Total / Occupied / Available / Cleaning / Maintenance', `${resources.beds_summary.total_beds} / ${resources.beds_summary.occupied_beds} / ${resources.beds_summary.available_beds} / ${resources.beds_summary.cleaning_beds} / ${resources.beds_summary.maintenance_beds}`, `Occupancy=${resources.beds_summary.occupancy_rate_pct ?? 'N/A'}%`],
  ];

  for (const d of departments.departments) {
    rows.push(['Department', d.department_name, `${d.service_orders_completed}/${d.service_orders_total} completed`, `pending=${d.service_orders_pending}`]);
  }

  const csv = rows.map((r) => r.map(escapeCsvCell).join(',')).join('\n');
  return { csv, generated_at: new Date().toISOString(), filters: overview.filters };
}

module.exports = {
  validateAndNormalizeFilters,
  getUserAssignedDepartments,
  getManagementOverview,
  getDepartmentPerformance,
  getStaffWorkload,
  getResourceUtilization,
  exportOperationalSummary,
};
