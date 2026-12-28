const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent, logSensitiveReportEvent } = require('./audit.service');

function genReportNo() {
  return `HMIS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

async function generateHmisReport({
  facilityId,
  periodType = 'monthly',
  periodStart,
  periodEnd,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  if (!facilityId || !periodStart || !periodEnd) {
    throw new AppError(400, 'facility_id, period_start, and period_end are required.', 'VALIDATION_ERROR');
  }
  const pStart = String(periodStart).slice(0, 10);
  const pEnd = String(periodEnd).slice(0, 10);
  if (pStart > pEnd) {
    throw new AppError(400, 'period_start must be on or before period_end.', 'VALIDATION_ERROR');
  }
  const startTs = `${pStart} 00:00:00`;
  const endTs = `${pEnd} 23:59:59`;
  const facId = Number(facilityId);

  return withTransaction(async (conn) => {
    const [[fac]] = await conn.execute(`SELECT id, name FROM facilities WHERE id = ?`, [facId]);
    if (!fac) throw new AppError(404, 'Facility not found.', 'NOT_FOUND');

    // 1. Outpatient attendance & consultations with sex/age breakdown
    const [[opdRow]] = await conn.execute(
      `SELECT COUNT(DISTINCT v.id) AS total_visits,
              COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN v.id ELSE NULL END) AS consulted_visits,
              COUNT(DISTINCT CASE WHEN p.sex = 'M' THEN v.id ELSE NULL END) AS male_visits,
              COUNT(DISTINCT CASE WHEN p.sex = 'F' THEN v.id ELSE NULL END) AS female_visits,
              COUNT(DISTINCT CASE WHEN TIMESTAMPDIFF(YEAR, p.date_of_birth, v.created_at) < 5 THEN v.id ELSE NULL END) AS under_5_visits
       FROM visits v
       JOIN patients p ON p.id = v.patient_id
       LEFT JOIN consultations c ON c.visit_id = v.id
       WHERE v.facility_id = ? AND v.created_at BETWEEN ? AND ? AND v.status <> 'cancelled'`,
      [facId, startTs, endTs]
    );

    // 2. Inpatient admissions, discharges & ALOS
    const [[ipdRow]] = await conn.execute(
      `SELECT COUNT(*) AS admissions_count,
              SUM(CASE WHEN status = 'discharged' THEN 1 ELSE 0 END) AS discharges_count,
              COALESCE(AVG(CASE WHEN discharged_at IS NOT NULL THEN GREATEST(1, TIMESTAMPDIFF(DAY, admitted_at, discharged_at)) ELSE NULL END), 0) AS avg_los_days
       FROM admissions
       WHERE facility_id = ? AND admitted_at BETWEEN ? AND ?`,
      [facId, startTs, endTs]
    );

    // 3. Maternal / Child Immunizations
    const [[immRow]] = await conn.execute(
      `SELECT COUNT(*) AS immunizations_count
       FROM patient_immunizations
       WHERE facility_id = ? AND status = 'administered' AND administered_date BETWEEN ? AND ?`,
      [facId, pStart, pEnd]
    );

    // 4. Disease / Morbidity by HMIS group
    const [morbRows] = await conn.execute(
      `SELECT COALESCE(d.hmis_group, 'Uncategorized') AS hmis_group, COUNT(*) AS cases_count
       FROM consultation_diagnoses cd
       JOIN consultations c ON c.id = cd.consultation_id
       JOIN visits v ON v.id = c.visit_id
       JOIN diagnoses d ON d.id = cd.diagnosis_id
       WHERE v.facility_id = ? AND cd.created_at BETWEEN ? AND ?
       GROUP BY COALESCE(d.hmis_group, 'Uncategorized')
       ORDER BY cases_count DESC`,
      [facId, startTs, endTs]
    );
    const totalDx = morbRows.reduce((s, r) => s + Number(r.cases_count || 0), 0);

    // 5. Laboratory & Imaging orders completed
    const [[diagRow]] = await conn.execute(
      `SELECT SUM(CASE WHEN s.service_type = 'lab' THEN 1 ELSE 0 END) AS lab_orders,
              SUM(CASE WHEN s.service_type = 'imaging' THEN 1 ELSE 0 END) AS imaging_orders,
              SUM(CASE WHEN so.status = 'released' THEN 1 ELSE 0 END) AS released_reports
       FROM service_orders so
       LEFT JOIN services s ON s.id = so.service_id
       WHERE so.facility_id = ? AND so.created_at BETWEEN ? AND ? AND so.status <> 'cancelled'`,
      [facId, startTs, endTs]
    );

    // 6. Pharmacy dispensations & stockouts
    const [[pharmRow]] = await conn.execute(
      `SELECT COUNT(*) AS dispensations_count,
              COALESCE(SUM(quantity_dispensed), 0) AS units_dispensed
       FROM prescription_dispensations pd
       JOIN visits v ON v.id = pd.visit_id
       WHERE v.facility_id = ? AND pd.status = 'recorded' AND pd.dispensed_at BETWEEN ? AND ?`,
      [facId, startTs, endTs]
    );
    const [[stockRow]] = await conn.execute(
      `SELECT COUNT(*) AS active_drugs,
              SUM(CASE WHEN stock_qty <= 0 THEN 1 ELSE 0 END) AS stockout_drugs
       FROM drugs WHERE is_active = 1`
    );

    // 7. Referrals & Transfers
    const [[refRow]] = await conn.execute(
      `SELECT COUNT(*) AS total_transfers,
              SUM(CASE WHEN referral_scope = 'external' THEN 1 ELSE 0 END) AS external_referrals
       FROM transfers
       WHERE facility_id = ? AND decided_at BETWEEN ? AND ?`,
      [facId, startTs, endTs]
    );

    // 8. Insurance vs Self-Pay Utilization
    const [[finRow]] = await conn.execute(
      `SELECT COUNT(*) AS total_invoices,
              SUM(CASE WHEN payer_type = 'insurance' THEN 1 ELSE 0 END) AS insured_invoices,
              SUM(CASE WHEN payer_type = 'self_pay' THEN 1 ELSE 0 END) AS self_pay_invoices
       FROM invoices
       WHERE facility_id = ? AND created_at BETWEEN ? AND ? AND status <> 'cancelled'`,
      [facId, startTs, endTs]
    );

    // Data Completeness & Validation Checks
    const [[missingDemo]] = await conn.execute(
      `SELECT COUNT(DISTINCT p.id) AS cnt
       FROM visits v JOIN patients p ON p.id = v.patient_id
       WHERE v.facility_id = ? AND v.created_at BETWEEN ? AND ?
         AND (p.sex IS NULL OR p.date_of_birth IS NULL)`,
      [facId, startTs, endTs]
    );
    const [[unfinalized]] = await conn.execute(
      `SELECT COUNT(*) AS cnt
       FROM consultations c JOIN visits v ON v.id = c.visit_id
       WHERE v.facility_id = ? AND c.created_at BETWEEN ? AND ? AND c.status NOT IN ('completed','closed')`,
      [facId, startTs, endTs]
    );
    const [[uncodedDx]] = await conn.execute(
      `SELECT COUNT(*) AS cnt
       FROM consultation_diagnoses cd
       JOIN consultations c ON c.id = cd.consultation_id
       JOIN visits v ON v.id = c.visit_id
       JOIN diagnoses d ON d.id = cd.diagnosis_id
       WHERE v.facility_id = ? AND cd.created_at BETWEEN ? AND ? AND (d.hmis_group IS NULL OR d.icd11_code IS NULL)`,
      [facId, startTs, endTs]
    );

    const warnings = [];
    if (Number(missingDemo?.cnt || 0) > 0) warnings.push({ code: 'MISSING_DEMOGRAPHICS', count: Number(missingDemo.cnt), message: 'Patients with missing sex or DOB in period.' });
    if (Number(unfinalized?.cnt || 0) > 0) warnings.push({ code: 'UNFINALIZED_CONSULTATIONS', count: Number(unfinalized.cnt), message: 'Unfinalized consultations in period.' });
    if (Number(uncodedDx?.cnt || 0) > 0) warnings.push({ code: 'UNCODED_DIAGNOSES', count: Number(uncodedDx.cnt), message: 'Diagnoses missing ICD-11 or HMIS group.' });

    const penalty = Math.min(50, warnings.length * 10);
    const completenessScore = Number((100 - penalty).toFixed(2));
    const reportNo = genReportNo();

    const indicators = [
      {
        code: 'HMIS-OPD-01',
        category: 'Outpatient',
        name: 'Outpatient Visits & Consultations',
        numerator: Number(opdRow?.consulted_visits || 0),
        denominator: Number(opdRow?.total_visits || 0) || null,
        result: Number(opdRow?.total_visits || 0),
        unit: 'visits',
        breakdown: {
          male: Number(opdRow?.male_visits || 0),
          female: Number(opdRow?.female_visits || 0),
          under_5: Number(opdRow?.under_5_visits || 0),
          consulted: Number(opdRow?.consulted_visits || 0),
        },
      },
      {
        code: 'HMIS-IPD-01',
        category: 'Inpatient',
        name: 'Inpatient Admissions, Discharges & ALOS',
        numerator: Number(ipdRow?.discharges_count || 0),
        denominator: Number(ipdRow?.admissions_count || 0) || null,
        result: Number(Number(ipdRow?.avg_los_days || 0).toFixed(2)),
        unit: 'days_alos',
        breakdown: {
          admissions: Number(ipdRow?.admissions_count || 0),
          discharges: Number(ipdRow?.discharges_count || 0),
          avg_los_days: Number(Number(ipdRow?.avg_los_days || 0).toFixed(2)),
        },
      },
      {
        code: 'HMIS-MCH-01',
        category: 'Maternal & Child Health',
        name: 'Immunizations Administered',
        numerator: Number(immRow?.immunizations_count || 0),
        denominator: null,
        result: Number(immRow?.immunizations_count || 0),
        unit: 'doses',
        breakdown: null,
      },
      {
        code: 'HMIS-MORB-01',
        category: 'Morbidity',
        name: 'Diagnoses Recorded by HMIS Group',
        numerator: totalDx,
        denominator: Number(opdRow?.consulted_visits || 0) || null,
        result: totalDx,
        unit: 'diagnoses',
        breakdown: morbRows,
      },
      {
        code: 'HMIS-DIAG-01',
        category: 'Diagnostics',
        name: 'Lab & Imaging Services Released',
        numerator: Number(diagRow?.released_reports || 0),
        denominator: Number(diagRow?.lab_orders || 0) + Number(diagRow?.imaging_orders || 0) || null,
        result: Number(diagRow?.released_reports || 0),
        unit: 'reports',
        breakdown: {
          lab_orders: Number(diagRow?.lab_orders || 0),
          imaging_orders: Number(diagRow?.imaging_orders || 0),
        },
      },
      {
        code: 'HMIS-PHARM-01',
        category: 'Pharmacy',
        name: 'Pharmacy Dispensations & Stock Availability',
        numerator: Number(pharmRow?.dispensations_count || 0),
        denominator: Number(stockRow?.active_drugs || 0) || null,
        result: Number(pharmRow?.units_dispensed || 0),
        unit: 'units',
        breakdown: {
          active_drugs: Number(stockRow?.active_drugs || 0),
          stockout_drugs: Number(stockRow?.stockout_drugs || 0),
        },
      },
      {
        code: 'HMIS-REF-01',
        category: 'Referrals',
        name: 'Patient Transfers & External Referrals',
        numerator: Number(refRow?.external_referrals || 0),
        denominator: Number(refRow?.total_transfers || 0) || null,
        result: Number(refRow?.total_transfers || 0),
        unit: 'transfers',
        breakdown: {
          external_referrals: Number(refRow?.external_referrals || 0),
          internal_transfers: Number(refRow?.total_transfers || 0) - Number(refRow?.external_referrals || 0),
        },
      },
      {
        code: 'HMIS-FIN-01',
        category: 'Utilization',
        name: 'Insured vs Self-Pay Utilization',
        numerator: Number(finRow?.insured_invoices || 0),
        denominator: Number(finRow?.total_invoices || 0) || null,
        result: Number(finRow?.total_invoices || 0),
        unit: 'invoices',
        breakdown: {
          insured_invoices: Number(finRow?.insured_invoices || 0),
          self_pay_invoices: Number(finRow?.self_pay_invoices || 0),
        },
      },
    ];

    const [ins] = await conn.execute(
      `INSERT INTO hmis_reports
         (report_no, facility_id, period_type, period_start, period_end, status,
          completeness_score, validation_warnings_json, summary_json, prepared_by, submission_channel, notes)
       VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, 'manual_export_only', ?)`,
      [
        reportNo,
        facId,
        periodType,
        pStart,
        pEnd,
        completenessScore,
        JSON.stringify(warnings),
        JSON.stringify({ facility_name: fac.name, indicator_count: indicators.length }),
        actorId,
        notes || null,
      ]
    );
    const reportId = ins.insertId;

    for (const ind of indicators) {
      await conn.execute(
        `INSERT INTO hmis_report_indicators
           (hmis_report_id, indicator_code, category, indicator_name, numerator, denominator, calculated_result, unit, breakdown_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          reportId,
          ind.code,
          ind.category,
          ind.name,
          ind.numerator,
          ind.denominator,
          ind.result,
          ind.unit,
          ind.breakdown ? JSON.stringify(ind.breakdown) : null,
        ]
      );
    }

    await conn.execute(
      `INSERT INTO hmis_report_events (hmis_report_id, event_type, actor_id, reason) VALUES (?, 'generated', ?, ?)`,
      [reportId, actorId, `Generated ${periodType} HMIS report (${pStart} to ${pEnd})`]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'hmis_reports', recordId: reportId, newValue: { report_no: reportNo, facility_id: facId, period_start: pStart, period_end: pEnd }, ...requestMeta },
      conn
    );

    return getHmisReportByIdTx(conn, reportId);
  });
}

async function getHmisReportByIdTx(conn, reportId) {
  const [[report]] = await conn.execute(
    `SELECT r.*, f.name AS facility_name, u.full_name AS prepared_by_name,
            rv.full_name AS reviewed_by_name, ap.full_name AS approved_by_name
     FROM hmis_reports r
     JOIN facilities f ON f.id = r.facility_id
     LEFT JOIN users u ON u.id = r.prepared_by
     LEFT JOIN users rv ON rv.id = r.reviewed_by
     LEFT JOIN users ap ON ap.id = r.approved_by
     WHERE r.id = ?`,
    [Number(reportId)]
  );
  if (!report) return null;
  const [indicators] = await conn.execute(`SELECT * FROM hmis_report_indicators WHERE hmis_report_id = ? ORDER BY id ASC`, [report.id]);
  const [events] = await conn.execute(
    `SELECT e.*, u.full_name AS actor_name FROM hmis_report_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.hmis_report_id = ? ORDER BY e.id ASC`,
    [report.id]
  );
  return {
    ...report,
    validation_warnings: report.validation_warnings_json ? JSON.parse(report.validation_warnings_json) : [],
    summary: report.summary_json ? JSON.parse(report.summary_json) : {},
    external_submission_configured: false,
    indicators: indicators.map((i) => ({ ...i, breakdown: i.breakdown_json ? JSON.parse(i.breakdown_json) : null })),
    events,
  };
}

async function listHmisReports({ facilityIds = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND r.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (status) {
    where += ' AND r.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT r.id, r.report_no, r.facility_id, f.name AS facility_name, r.period_type,
            DATE_FORMAT(r.period_start, '%Y-%m-%d') AS period_start,
            DATE_FORMAT(r.period_end, '%Y-%m-%d') AS period_end,
            r.status, r.completeness_score, r.submission_channel, r.created_at,
            u.full_name AS prepared_by_name, ap.full_name AS approved_by_name
     FROM hmis_reports r
     JOIN facilities f ON f.id = r.facility_id
     LEFT JOIN users u ON u.id = r.prepared_by
     LEFT JOIN users ap ON ap.id = r.approved_by
     WHERE ${where}
     ORDER BY r.created_at DESC, r.id DESC`,
    params
  );
  return rows;
}

async function getHmisReportById({ reportId, facilityIds = null }) {
  const data = await getHmisReportByIdTx(pool, reportId);
  if (!data) throw new AppError(404, 'HMIS report not found.', 'NOT_FOUND');
  if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(data.facility_id))) {
    throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
  }
  return data;
}

async function reviewHmisReport({ reportId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[rep]] = await conn.execute(`SELECT * FROM hmis_reports WHERE id = ? FOR UPDATE`, [Number(reportId)]);
    if (!rep) throw new AppError(404, 'HMIS report not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(rep.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (rep.status !== 'draft') throw new AppError(409, `Cannot review report from status "${rep.status}".`, 'INVALID_STATUS_TRANSITION');
    await conn.execute(`UPDATE hmis_reports SET status = 'reviewed', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`, [actorId, rep.id]);
    await conn.execute(`INSERT INTO hmis_report_events (hmis_report_id, event_type, actor_id, reason) VALUES (?, 'reviewed', ?, 'Reviewed HMIS indicators')`, [rep.id, actorId]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hmis_reports', recordId: rep.id, newValue: { status: 'reviewed' }, ...requestMeta }, conn);
    return getHmisReportByIdTx(conn, rep.id);
  });
}

async function approveHmisReport({ reportId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[rep]] = await conn.execute(`SELECT * FROM hmis_reports WHERE id = ? FOR UPDATE`, [Number(reportId)]);
    if (!rep) throw new AppError(404, 'HMIS report not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(rep.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (rep.status !== 'reviewed') throw new AppError(409, `Report must be reviewed before approval.`, 'INVALID_STATUS_TRANSITION');
    if (Number(rep.prepared_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: preparer cannot approve own HMIS report.', 'SELF_APPROVAL_BLOCKED');
    }
    await conn.execute(`UPDATE hmis_reports SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?`, [actorId, rep.id]);
    await conn.execute(`INSERT INTO hmis_report_events (hmis_report_id, event_type, actor_id, reason) VALUES (?, 'approved', ?, 'Approved for MOH export')`, [rep.id, actorId]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hmis_reports', recordId: rep.id, newValue: { status: 'approved' }, ...requestMeta }, conn);
    return getHmisReportByIdTx(conn, rep.id);
  });
}

async function reopenHmisReport({ reportId, reason, actorId, facilityIds = null, requestMeta = {} }) {
  if (!reason || !String(reason).trim()) throw new AppError(400, 'Reopen reason is required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    const [[rep]] = await conn.execute(`SELECT * FROM hmis_reports WHERE id = ? FOR UPDATE`, [Number(reportId)]);
    if (!rep) throw new AppError(404, 'HMIS report not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(rep.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (rep.status === 'draft') throw new AppError(409, 'Report is already in draft status.', 'INVALID_STATUS_TRANSITION');
    await conn.execute(`UPDATE hmis_reports SET status = 'draft' WHERE id = ?`, [rep.id]);
    await conn.execute(`INSERT INTO hmis_report_events (hmis_report_id, event_type, actor_id, reason) VALUES (?, 'reopened', ?, ?)`, [rep.id, actorId, String(reason).trim()]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hmis_reports', recordId: rep.id, newValue: { status: 'draft', reopen_reason: reason }, ...requestMeta }, conn);
    return getHmisReportByIdTx(conn, rep.id);
  });
}

async function exportHmisReport({ reportId, actorId, facilityIds = null, requestMeta = {} }) {
  const report = await getHmisReportById({ reportId, facilityIds });
  if (!['approved', 'exported'].includes(report.status)) {
    throw new AppError(409, 'HMIS report must be approved before exporting.', 'APPROVAL_REQUIRED');
  }

  await logSensitiveReportEvent({
    userId: actorId,
    reportType: 'hmis_moh_report',
    action: 'export',
    facilityId: report.facility_id,
    recordCount: report.indicators.length,
    filters: { report_no: report.report_no, period_start: report.period_start, period_end: report.period_end },
    ...requestMeta,
  });

  await pool.execute(`UPDATE hmis_reports SET status = 'exported' WHERE id = ? AND status = 'approved'`, [report.id]);
  await pool.execute(`INSERT INTO hmis_report_events (hmis_report_id, event_type, actor_id, reason) VALUES (?, 'exported', ?, 'Exported aggregate CSV (no PII)')`, [report.id, actorId]);

  const lines = [
    ['report_no', 'facility_name', 'period_start', 'period_end', 'indicator_code', 'category', 'indicator_name', 'numerator', 'denominator', 'calculated_result', 'unit'].join(','),
    ...report.indicators.map((ind) =>
      [
        report.report_no,
        `"${String(report.facility_name || '').replace(/"/g, '""')}"`,
        String(report.period_start).slice(0, 10),
        String(report.period_end).slice(0, 10),
        ind.indicator_code,
        `"${ind.category}"`,
        `"${ind.indicator_name}"`,
        ind.numerator,
        ind.denominator ?? '',
        ind.calculated_result,
        ind.unit,
      ].join(',')
    ),
  ];

  return { filename: `${report.report_no}.csv`, csv: lines.join('\n'), report_no: report.report_no };
}

module.exports = {
  generateHmisReport,
  listHmisReports,
  getHmisReportById,
  reviewHmisReport,
  approveHmisReport,
  reopenHmisReport,
  exportHmisReport,
};
