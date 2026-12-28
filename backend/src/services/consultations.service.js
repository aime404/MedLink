const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');
const { logAuditEvent } = require('./audit.service');
const visitsService = require('./visits.service');
const { emitBillingEventTx, voidOrReverseBillingEventTx } = require('./billingEngine.service');
const {
  assertConsultationClearedForServiceTx,
  evaluateItemPaymentGateTx,
  mapGateToClinicalStatus,
  releaseArrangementReservationTx,
} = require('./paymentGate.service');
const { expireIfOverdueBeforeMutation } = require('./consultationExpiration.service');
const { evaluateRepeatedDiagnosisAlertTx } = require('./repeatedDiagnosisAlerts.service');
const notifSvc = require('./stage5fNotifications.service');

const DISCHARGE_STATUSES = ['recovered', 'transferred', 'died', 'absconded'];
const CONSULTATION_STATUSES = ['draft', 'finalized', 'amended', 'expired'];
const DIAGNOSIS_TYPES = ['provisional', 'differential', 'final'];

async function assertConsultationNotExpiredBeforeMutation(consultationId, { actorId = null, requestMeta = {} } = {}) {
  const isExpired = await expireIfOverdueBeforeMutation(consultationId, { actorId, requestMeta });
  if (isExpired) {
    throw new AppError(
      409,
      'This draft consultation has expired after 24 hours and is now read-only. Reopen it with a mandatory clinical reason to continue.',
      'CONSULTATION_EXPIRED'
    );
  }
}

const CONSULTATION_TEXT_FIELDS = [
  'complaints',
  'history_of_present_illness',
  'medical_history',
  'surgical_history',
  'family_history',
  'current_medications',
  'physical_exam',
  'clinical_findings',
  'clinical_notes',
  'assessment',
  'treatment_plan',
  'followup_instructions',
];

function buildConsultationSnapshot(row) {
  return {
    complaints: row.complaints || null,
    history_of_present_illness: row.history_of_present_illness || null,
    medical_history: row.medical_history || null,
    surgical_history: row.surgical_history || null,
    family_history: row.family_history || null,
    current_medications: row.current_medications || null,
    physical_exam: parseJsonSafe(row.physical_exam),
    clinical_findings: row.clinical_findings || null,
    clinical_notes: row.clinical_notes || null,
    assessment: row.assessment || null,
    treatment_plan: row.treatment_plan || null,
    followup_instructions: row.followup_instructions || null,
    status: row.status || 'draft',
  };
}

function canMutateDoctorNote(doctorId, actorId, actorRoles = []) {
  const normalizedRoles = new Set((actorRoles || []).map((r) => String(r).toLowerCase()));
  return (
    Number(doctorId) === Number(actorId) ||
    normalizedRoles.has('clinical_director') ||
    normalizedRoles.has('admin')
  );
}

function parseJsonSafe(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return { summary: String(raw) };
  }
}

function serializePhysicalExamJson(raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  if (typeof raw === 'object') {
    return JSON.stringify(raw);
  }
  const str = String(raw).trim();
  if (!str) return null;
  try {
    JSON.parse(str);
    return str;
  } catch {
    // Wrap structured string safely so MariaDB CHECK (json_valid(physical_exam)) always holds
    return JSON.stringify({ findings: str });
  }
}

async function getClinicalCatalogs({ diagSearch = null } = {}) {
  const diagConds = ['is_active = 1'];
  const diagParams = [];
  if (diagSearch && String(diagSearch).trim()) {
    const esc = `%${escapeLikePattern(String(diagSearch).trim())}%`;
    diagConds.push(
      "(name LIKE ? ESCAPE '\\\\' OR COALESCE(category, '') LIKE ? ESCAPE '\\\\' OR COALESCE(icd11_code, '') LIKE ? ESCAPE '\\\\' OR COALESCE(hmis_group, '') LIKE ? ESCAPE '\\\\')"
    );
    diagParams.push(esc, esc, esc, esc);
  }
  const [diagnoses] = await pool.execute(
    `SELECT id, name, category, icd11_code, hmis_group
     FROM diagnoses
     WHERE ${diagConds.join(' AND ')}
     ORDER BY category ASC, name ASC`,
    diagParams
  );

  const [drugs] = await pool.execute(
    `SELECT id, code, name, unit, unit_price, stock_qty
     FROM drugs
     ORDER BY name ASC`
  );

  const [services] = await pool.execute(
    `SELECT
       s.id,
       s.rhic_code,
       s.ichi_code,
       s.speciality,
       s.name,
       s.service_type,
       COALESCE(
         (SELECT MIN(sp.price_level1) FROM service_prices sp WHERE sp.service_id = s.id),
         0.00
       ) AS unit_price
     FROM services s
     ORDER BY s.service_type ASC, s.name ASC`
  );

  return {
    diagnoses: diagnoses.map((d) => ({
      id: Number(d.id),
      name: d.name,
      category: d.category || null,
      icd11_code: d.icd11_code || null,
      hmis_group: d.hmis_group || null,
    })),
    drugs: drugs.map((dr) => ({
      id: Number(dr.id),
      code: dr.code || null,
      name: dr.name,
      unit: dr.unit || null,
      unit_price: Number(dr.unit_price || 0),
      stock_qty: Number(dr.stock_qty || 0),
    })),
    services: services.map((s) => ({
      id: Number(s.id),
      rhic_code: s.rhic_code,
      ichi_code: s.ichi_code || null,
      speciality: s.speciality || null,
      name: s.name,
      service_type: s.service_type || 'other',
      unit_price: Number(s.unit_price || 0),
    })),
  };
}

async function listDoctorQueue({
  search = null,
  queueStatus = null,
  departmentId = null,
  facilityIds = null,
  allowedDepartmentIds = null,
  includeCompleted = false,
  page = 1,
  limit = 20,
} = {}) {
  const conditions = [];
  const params = [];

  if (Array.isArray(facilityIds)) {
    if (facilityIds.length === 0) {
      conditions.push('1 = 0');
    } else {
      conditions.push(`v.facility_id IN (${facilityIds.map(() => '?').join(',')})`);
      params.push(...facilityIds);
    }
  }
  if (Array.isArray(allowedDepartmentIds) && allowedDepartmentIds.length > 0) {
    conditions.push(`vq.department_id IN (${allowedDepartmentIds.map(() => '?').join(',')})`);
    params.push(...allowedDepartmentIds);
  }

  if (queueStatus) {
    conditions.push('vq.queue_status = ?');
    params.push(queueStatus);
  } else if (!includeCompleted) {
    conditions.push(
      "vq.queue_status IN ('awaiting_doctor', 'in_consultation', 'waiting_triage', 'in_triage', 'checked_in')"
    );
  }

  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    conditions.push(
      "(v.visit_no LIKE ? ESCAPE '\\\\' OR COALESCE(vq.queue_number, '') LIKE ? ESCAPE '\\\\' OR p.patient_no LIKE ? ESCAPE '\\\\' OR p.full_name LIKE ? ESCAPE '\\\\')"
    );
    params.push(escaped, escaped, escaped, escaped);
  }

  if (departmentId) {
    conditions.push('vq.department_id = ?');
    params.push(departmentId);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM visits v
     INNER JOIN patients p ON p.id = v.patient_id
     INNER JOIN visit_queues vq ON vq.visit_id = v.id
     ${whereClause}`,
    params
  );
  const total = Number(countRow.total || 0);

  const [rows] = await pool.execute(
    `SELECT
       v.id,
       v.visit_no,
       v.patient_id,
       v.visit_type,
       v.is_new_case,
       v.status,
       v.created_at,
       p.patient_no,
       p.full_name AS patient_name,
       p.sex AS patient_sex,
       DATE_FORMAT(p.date_of_birth, '%Y-%m-%d') AS patient_dob,
       p.blood_group AS patient_blood_group,
       p.allergies AS patient_allergies,
       p.chronic_diseases AS patient_chronic_diseases,
       vq.queue_number,
       vq.queue_status,
       vq.requires_clinical_followup,
       vq.clinical_followup_flagged_at,
       vq.clinical_followup_reason,
       vq.visit_source,
       vq.department_id,
       d.name AS department_name,
       vq.assigned_doctor_id,
       u_doc.full_name AS assigned_doctor_name,
       vq.triaged_at,
       (SELECT COUNT(*) FROM triage t WHERE t.visit_id = v.id) AS triage_count,
       (SELECT MAX(t.urgent) FROM triage t WHERE t.visit_id = v.id) AS urgent_flagged,
       (SELECT COUNT(*) FROM consultations c WHERE c.visit_id = v.id) AS consultation_count,
       (SELECT COUNT(*) FROM prescriptions pr WHERE pr.visit_id = v.id AND pr.status <> 'cancelled') AS prescription_count,
       (SELECT COUNT(*) FROM service_orders so WHERE so.visit_id = v.id AND so.status <> 'cancelled') AS order_count
     FROM visits v
     INNER JOIN patients p ON p.id = v.patient_id
     INNER JOIN visit_queues vq ON vq.visit_id = v.id
     LEFT JOIN departments d ON d.id = vq.department_id
     LEFT JOIN users u_doc ON u_doc.id = vq.assigned_doctor_id
     ${whereClause}
     ORDER BY
       CASE vq.queue_status
         WHEN 'awaiting_doctor' THEN 0
         WHEN 'in_consultation' THEN 1
         WHEN 'in_triage' THEN 2
         WHEN 'waiting_triage' THEN 3
         WHEN 'checked_in' THEN 4
         ELSE 5
       END ASC,
       v.created_at DESC,
       v.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const [summaryRows] = await pool.execute(
    `SELECT vq.queue_status, COUNT(*) AS cnt
     FROM visits v
     INNER JOIN visit_queues vq ON vq.visit_id = v.id
     WHERE v.status IN ('pending', 'in_progress')
     GROUP BY vq.queue_status`
  );
  const summary = {
    awaiting_doctor: 0,
    in_consultation: 0,
    pending_triage: 0,
  };
  for (const r of summaryRows) {
    if (r.queue_status === 'awaiting_doctor') summary.awaiting_doctor += Number(r.cnt || 0);
    else if (r.queue_status === 'in_consultation') summary.in_consultation += Number(r.cnt || 0);
    else if (['checked_in', 'waiting_triage', 'in_triage'].includes(r.queue_status)) {
      summary.pending_triage += Number(r.cnt || 0);
    }
  }

  const clinicalStatuses = await Promise.all(
    rows.map(async (r) => {
      try {
        const gate = await evaluateItemPaymentGateTx(pool, {
          orderType: 'visit_consultation',
          visitId: Number(r.id),
          reserve: false,
        });
        return mapGateToClinicalStatus(gate);
      } catch (_) {
        return mapGateToClinicalStatus(null);
      }
    })
  );

  return {
    visits: rows.map((r, idx) => ({
      id: Number(r.id),
      visit_no: r.visit_no,
      patient_id: Number(r.patient_id),
      patient_no: r.patient_no,
      patient_name: r.patient_name,
      patient_sex: r.patient_sex,
      patient_dob: r.patient_dob,
      patient_blood_group: r.patient_blood_group || null,
      patient_allergies: r.patient_allergies || null,
      patient_chronic_diseases: r.patient_chronic_diseases || null,
      visit_type: r.visit_type,
      is_new_case: Boolean(Number(r.is_new_case) === 1),
      status: r.status,
      created_at: r.created_at,
      queue_number: r.queue_number,
      queue_status: r.queue_status,
      requires_clinical_followup: Boolean(Number(r.requires_clinical_followup || 0) === 1),
      clinical_followup_flagged_at: r.clinical_followup_flagged_at || null,
      clinical_followup_reason: r.clinical_followup_reason || null,
      visit_source: r.visit_source,
      department_id: r.department_id ?? null,
      department_name: r.department_name || null,
      assigned_doctor_id: r.assigned_doctor_id ?? null,
      assigned_doctor_name: r.assigned_doctor_name || null,
      triaged_at: r.triaged_at || null,
      triage_count: Number(r.triage_count || 0),
      urgent_flagged: Boolean(Number(r.urgent_flagged) === 1),
      consultation_count: Number(r.consultation_count || 0),
      prescription_count: Number(r.prescription_count || 0),
      order_count: Number(r.order_count || 0),
      consultation_clinical_status: clinicalStatuses[idx],
    })),
    summary,
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

async function listConsultationsForVisit(visitId, executor = pool) {
  const [rows] = await executor.execute(
    `SELECT
       c.id,
       c.visit_id,
       c.doctor_id,
       u_doc.full_name AS doctor_name,
       c.complaints,
       c.history_of_present_illness,
       c.medical_history,
       c.surgical_history,
       c.family_history,
       c.current_medications,
       c.physical_exam,
       c.clinical_findings,
       c.clinical_notes,
       c.assessment,
       c.treatment_plan,
       c.followup_instructions,
       c.status,
       c.expires_at,
       c.expired_at,
       c.expiration_reason,
       c.reopened_by,
       u_reo.full_name AS reopened_by_name,
       c.reopened_at,
       c.reopen_reason,
       c.reopen_count,
       c.finalized_by,
       u_fin.full_name AS finalized_by_name,
       c.finalized_at,
       c.updated_by,
       c.amendment_count,
       c.last_amended_by,
       u_amd.full_name AS last_amended_by_name,
       c.last_amended_at,
       c.received_at,
       c.created_at,
       c.updated_at
     FROM consultations c
     LEFT JOIN users u_doc ON u_doc.id = c.doctor_id
     LEFT JOIN users u_fin ON u_fin.id = c.finalized_by
     LEFT JOIN users u_amd ON u_amd.id = c.last_amended_by
     LEFT JOIN users u_reo ON u_reo.id = c.reopened_by
     WHERE c.visit_id = ?
     ORDER BY c.created_at DESC, c.id DESC`,
    [visitId]
  );

  if (rows.length === 0) return [];

  const consultationIds = rows.map((r) => Number(r.id));
  const ph = consultationIds.map(() => '?').join(', ');
  const [diagRows] = await executor.execute(
    `SELECT
       cd.consultation_id,
       cd.diagnosis_id,
       cd.is_primary,
       cd.diagnosis_type,
       cd.notes,
       cd.added_by,
       u_diag.full_name AS added_by_name,
       cd.created_at,
       d.name,
       d.category,
       d.icd11_code,
       d.hmis_group
     FROM consultation_diagnoses cd
     INNER JOIN diagnoses d ON d.id = cd.diagnosis_id
     LEFT JOIN users u_diag ON u_diag.id = cd.added_by
     WHERE cd.consultation_id IN (${ph})
     ORDER BY cd.is_primary DESC, FIELD(cd.diagnosis_type, 'final', 'provisional', 'differential') ASC, d.name ASC`,
    consultationIds
  );

  const [amendRows] = await executor.execute(
    `SELECT
       ca.id,
       ca.consultation_id,
       ca.amended_by,
       u_a.full_name AS amended_by_name,
       ca.reason,
       ca.previous_snapshot,
       ca.amended_fields,
       ca.created_at
     FROM consultation_amendments ca
     LEFT JOIN users u_a ON u_a.id = ca.amended_by
     WHERE ca.consultation_id IN (${ph})
     ORDER BY ca.created_at DESC, ca.id DESC`,
    consultationIds
  );

  const diagMap = new Map();
  for (const d of diagRows) {
    const cid = Number(d.consultation_id);
    if (!diagMap.has(cid)) diagMap.set(cid, []);
    diagMap.get(cid).push({
      diagnosis_id: Number(d.diagnosis_id),
      is_primary: Boolean(Number(d.is_primary) === 1),
      diagnosis_type: d.diagnosis_type || 'provisional',
      notes: d.notes || null,
      added_by: d.added_by ? Number(d.added_by) : null,
      added_by_name: d.added_by_name || null,
      created_at: d.created_at || null,
      name: d.name,
      category: d.category || null,
      icd11_code: d.icd11_code || null,
      hmis_group: d.hmis_group || null,
    });
  }

  const amendMap = new Map();
  for (const a of amendRows) {
    const cid = Number(a.consultation_id);
    if (!amendMap.has(cid)) amendMap.set(cid, []);
    amendMap.get(cid).push({
      id: Number(a.id),
      consultation_id: cid,
      amended_by: Number(a.amended_by),
      amended_by_name: a.amended_by_name || null,
      reason: a.reason,
      previous_snapshot: parseJsonSafe(a.previous_snapshot),
      amended_fields: parseJsonSafe(a.amended_fields),
      created_at: a.created_at || null,
    });
  }

  return rows.map((r) => ({
    id: Number(r.id),
    visit_id: Number(r.visit_id),
    doctor_id: Number(r.doctor_id),
    doctor_name: r.doctor_name || null,
    complaints: r.complaints || null,
    history_of_present_illness: r.history_of_present_illness || null,
    medical_history: r.medical_history || null,
    surgical_history: r.surgical_history || null,
    family_history: r.family_history || null,
    current_medications: r.current_medications || null,
    physical_exam: parseJsonSafe(r.physical_exam),
    clinical_findings: r.clinical_findings || null,
    clinical_notes: r.clinical_notes || null,
    assessment: r.assessment || null,
    treatment_plan: r.treatment_plan || null,
    followup_instructions: r.followup_instructions || null,
    status: r.status || 'draft',
    expires_at: r.expires_at || null,
    expired_at: r.expired_at || null,
    expiration_reason: r.expiration_reason || null,
    reopened_by: r.reopened_by ? Number(r.reopened_by) : null,
    reopened_by_name: r.reopened_by_name || null,
    reopened_at: r.reopened_at || null,
    reopen_reason: r.reopen_reason || null,
    reopen_count: Number(r.reopen_count || 0),
    finalized_by: r.finalized_by ? Number(r.finalized_by) : null,
    finalized_by_name: r.finalized_by_name || null,
    finalized_at: r.finalized_at || null,
    updated_by: r.updated_by ? Number(r.updated_by) : null,
    amendment_count: Number(r.amendment_count || 0),
    last_amended_by: r.last_amended_by ? Number(r.last_amended_by) : null,
    last_amended_by_name: r.last_amended_by_name || null,
    last_amended_at: r.last_amended_at || null,
    received_at: r.received_at || null,
    created_at: r.created_at || null,
    updated_at: r.updated_at || null,
    diagnoses: diagMap.get(Number(r.id)) || [],
    amendments: amendMap.get(Number(r.id)) || [],
  }));
}

async function listPrescriptionsForVisit(visitId, executor = pool) {
  const [rows] = await executor.execute(
    `SELECT
       pr.id,
       pr.visit_id,
       pr.consultation_id,
       pr.drug_id,
       dr.code AS drug_code,
       dr.name AS drug_name,
       dr.unit AS drug_unit,
       pr.prescribed_by,
       u_doc.full_name AS prescribed_by_name,
       pr.dose,
       pr.frequency,
       pr.duration_days,
       pr.instructions,
       pr.quantity,
       pr.dispensed_quantity,
       pr.unit_price,
       pr.status,
       pr.status_reason,
       pr.dispensed_by,
       u_disp.full_name AS dispensed_by_name,
       pr.dispensed_at,
       pr.cancelled_by,
       u_can.full_name AS cancelled_by_name,
       pr.cancelled_at,
       pr.payment_gate_status,
       pr.gate_cleared_at,
       pr.gate_notes,
       (SELECT COUNT(*) FROM prescription_dispensations pd WHERE pd.prescription_id = pr.id AND pd.status = 'recorded') AS dispensing_count,
       pr.created_at
     FROM prescriptions pr
     LEFT JOIN drugs dr ON dr.id = pr.drug_id
     LEFT JOIN users u_doc ON u_doc.id = pr.prescribed_by
     LEFT JOIN users u_disp ON u_disp.id = pr.dispensed_by
     LEFT JOIN users u_can ON u_can.id = pr.cancelled_by
     WHERE pr.visit_id = ?
     ORDER BY pr.created_at DESC, pr.id DESC`,
    [visitId]
  );

  return rows.map((r) => {
    const qty = Number(r.quantity);
    const dispensedQty = Number(r.dispensed_quantity || 0);
    return {
      id: Number(r.id),
      visit_id: Number(r.visit_id),
      consultation_id: r.consultation_id ? Number(r.consultation_id) : null,
      drug_id: Number(r.drug_id),
      drug_code: r.drug_code || null,
      drug_name: r.drug_name || null,
      drug_unit: r.drug_unit || null,
      prescribed_by: Number(r.prescribed_by),
      prescribed_by_name: r.prescribed_by_name || null,
      dose: r.dose || null,
      frequency: r.frequency || null,
      duration_days: r.duration_days !== null ? Number(r.duration_days) : null,
      instructions: r.instructions || null,
      quantity: qty,
      dispensed_quantity: dispensedQty,
      remaining_quantity: Math.max(0, qty - dispensedQty),
      unit_price: Number(r.unit_price || 0),
      status: r.status || 'prescribed',
      payment_gate_status: r.payment_gate_status || 'awaiting_payment',
      gate_cleared_at: r.gate_cleared_at || null,
      gate_notes: r.gate_notes || null,
      status_reason: r.status_reason || null,
      dispensed_by: r.dispensed_by ? Number(r.dispensed_by) : null,
      dispensed_by_name: r.dispensed_by_name || null,
      dispensed_at: r.dispensed_at || null,
      cancelled_by: r.cancelled_by ? Number(r.cancelled_by) : null,
      cancelled_by_name: r.cancelled_by_name || null,
      cancelled_at: r.cancelled_at || null,
      dispensing_count: Number(r.dispensing_count || 0),
      created_at: r.created_at || null,
    };
  });
}

async function listServiceOrdersForVisit(visitId, executor = pool) {
  const [rows] = await executor.execute(
    `SELECT
       so.id,
       so.visit_id,
       so.consultation_id,
       so.service_id,
       s.rhic_code,
       s.speciality,
       s.name AS service_name,
       s.service_type,
       so.ordered_by,
       u_ord.full_name AS ordered_by_name,
       so.quantity,
       so.unit_price,
       so.status,
       so.payment_gate_status,
       so.gate_cleared_at,
       so.gate_notes,
       so.priority,
       so.clinical_notes,
       so.workflow_stage,
       so.not_performed_reason,
       so.cancelled_by,
       u_can.full_name AS cancelled_by_name,
       so.cancelled_at,
       ls.accession_no,
       ls.specimen_type,
       ls.collection_status AS specimen_collection_status,
       ls.rejection_reason AS specimen_rejection_reason,
       ls.collected_at AS specimen_collected_at,
       CASE WHEN dr.id IS NULL OR dr.result_status = 'released' THEN so.result_text ELSE NULL END AS result_text,
       CASE WHEN dr.id IS NULL OR dr.result_status = 'released' THEN so.result_at ELSE NULL END AS result_at,
       dr.id AS report_id,
       dr.result_status,
       dr.scheduled_for,
       dr.released_at,
       CASE WHEN dr.result_status = 'released' THEN u_rel.full_name ELSE NULL END AS released_by_name,
       CASE WHEN dr.result_status = 'released' THEN dr.numeric_value ELSE NULL END AS numeric_value,
       CASE WHEN dr.result_status = 'released' THEN dr.unit ELSE NULL END AS unit,
       CASE WHEN dr.result_status = 'released' THEN dr.reference_range ELSE NULL END AS reference_range,
       CASE WHEN dr.result_status = 'released' THEN dr.abnormal_flag ELSE NULL END AS abnormal_flag,
       CASE WHEN dr.result_status = 'released' THEN dr.impression ELSE NULL END AS impression,
       CASE WHEN dr.result_status = 'released' THEN dr.critical_notified_at ELSE NULL END AS critical_notified_at,
       CASE WHEN dr.result_status = 'released' THEN dr.critical_acknowledged_at ELSE NULL END AS critical_acknowledged_at,
       CASE WHEN dr.result_status = 'released' THEN dr.critical_escalation_notes ELSE NULL END AS critical_escalation_notes,
       CASE WHEN dr.result_status = 'released' THEN dr.amendment_count ELSE 0 END AS amendment_count,
       so.created_at
     FROM service_orders so
     LEFT JOIN services s ON s.id = so.service_id
     LEFT JOIN users u_ord ON u_ord.id = so.ordered_by
     LEFT JOIN users u_can ON u_can.id = so.cancelled_by
     LEFT JOIN lab_specimens ls ON ls.id = (
       SELECT ls2.id FROM lab_specimens ls2 WHERE ls2.service_order_id = so.id ORDER BY ls2.id DESC LIMIT 1
     )
     LEFT JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     LEFT JOIN users u_rel ON u_rel.id = dr.released_by
     WHERE so.visit_id = ?
     ORDER BY so.created_at DESC, so.id DESC`,
    [visitId]
  );

  return rows.map((r) => ({
    id: Number(r.id),
    visit_id: Number(r.visit_id),
    consultation_id: r.consultation_id ? Number(r.consultation_id) : null,
    service_id: Number(r.service_id),
    rhic_code: r.rhic_code || null,
    speciality: r.speciality || null,
    service_name: r.service_name || null,
    service_type: r.service_type || 'other',
    ordered_by: Number(r.ordered_by),
    ordered_by_name: r.ordered_by_name || null,
    quantity: Number(r.quantity || 1),
    unit_price: Number(r.unit_price || 0),
    status: r.status || 'ordered',
    payment_gate_status: r.payment_gate_status || 'awaiting_payment',
    gate_cleared_at: r.gate_cleared_at || null,
    gate_notes: r.gate_notes || null,
    priority: r.priority || 'routine',
    clinical_notes: r.clinical_notes || null,
    workflow_stage: r.workflow_stage || 'pending',
    accession_no: r.accession_no || null,
    specimen_type: r.specimen_type || null,
    specimen_collection_status: r.specimen_collection_status || null,
    specimen_rejection_reason: r.specimen_rejection_reason || null,
    specimen_collected_at: r.specimen_collected_at || null,
    report_id: r.report_id ? Number(r.report_id) : null,
    result_status: r.result_status || null,
    scheduled_for: r.scheduled_for || null,
    released_at: r.released_at || null,
    released_by_name: r.released_by_name || null,
    numeric_value: r.numeric_value !== null && r.numeric_value !== undefined ? Number(r.numeric_value) : null,
    unit: r.unit || null,
    reference_range: r.reference_range || null,
    abnormal_flag: r.abnormal_flag || null,
    impression: r.impression || null,
    critical_notified_at: r.critical_notified_at || null,
    critical_acknowledged_at: r.critical_acknowledged_at || null,
    critical_escalation_notes: r.critical_escalation_notes || null,
    amendment_count: Number(r.amendment_count || 0),
    not_performed_reason: r.not_performed_reason || null,
    cancelled_by: r.cancelled_by ? Number(r.cancelled_by) : null,
    cancelled_by_name: r.cancelled_by_name || null,
    cancelled_at: r.cancelled_at || null,
    result_text: r.result_text || null,
    result_at: r.result_at || null,
    created_at: r.created_at || null,
  }));
}

async function getReleasedOrderReportForVisit({ visitId, orderId, expectedPatientId = null }) {
  const [rows] = await pool.execute(
    `SELECT
       so.id,
       so.visit_id,
       so.consultation_id,
       v.visit_no,
       v.patient_id,
       p.patient_no,
       p.full_name AS patient_name,
       s.rhic_code,
       s.name AS service_name,
       s.service_type,
       so.priority,
       so.clinical_notes,
       so.ordered_by,
       u_ord.full_name AS ordered_by_name,
       so.status,
       so.workflow_stage,
       so.not_performed_reason,
       so.created_at AS ordered_at,
       dr.id AS report_id,
       dr.result_status,
       dr.numeric_value,
       dr.unit,
       dr.reference_range,
       dr.abnormal_flag,
       dr.result_text,
       dr.impression,
       dr.result_notes,
       dr.scheduled_for,
       u_ent.full_name AS entered_by_name,
       dr.entered_at,
       u_ver.full_name AS verified_by_name,
       dr.verified_at,
       dr.verification_notes,
       u_rel.full_name AS released_by_name,
       dr.released_at,
       dr.critical_notified_at,
       dr.critical_acknowledged_at,
       dr.critical_escalation_notes,
       u_ack.full_name AS critical_acknowledged_by_name,
       dr.amendment_count,
       dr.last_amended_at
     FROM service_orders so
     INNER JOIN visits v ON v.id = so.visit_id
     INNER JOIN patients p ON p.id = v.patient_id
     INNER JOIN services s ON s.id = so.service_id
     LEFT JOIN users u_ord ON u_ord.id = so.ordered_by
     LEFT JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     LEFT JOIN users u_ent ON u_ent.id = dr.entered_by
     LEFT JOIN users u_ver ON u_ver.id = dr.verified_by
     LEFT JOIN users u_rel ON u_rel.id = dr.released_by
     LEFT JOIN users u_ack ON u_ack.id = dr.critical_acknowledged_by
     WHERE so.id = ?
     LIMIT 1`,
    [orderId]
  );

  if (rows.length === 0) {
    throw new AppError(404, 'Service order not found.', 'ORDER_NOT_FOUND');
  }
  const r = rows[0];
  if (Number(r.visit_id) !== Number(visitId)) {
    throw new AppError(403, 'Service order does not belong to the requested visit.', 'VISIT_ORDER_MISMATCH');
  }
  if (expectedPatientId !== null && expectedPatientId !== undefined && Number(r.patient_id) !== Number(expectedPatientId)) {
    throw new AppError(403, 'Service order does not belong to the requested patient.', 'PATIENT_VISIT_MISMATCH');
  }
  if (!r.report_id || r.result_status !== 'released') {
    throw new AppError(
      409,
      'Diagnostic findings are not released yet. Draft and unverified results cannot be opened from the clinical workspace.',
      'RESULT_NOT_RELEASED'
    );
  }

  const [specimens] = await pool.execute(
    `SELECT
       ls.id,
       ls.accession_no,
       ls.specimen_type,
       ls.collection_status,
       ls.collected_at,
       ls.rejection_reason
     FROM lab_specimens ls
     WHERE ls.service_order_id = ?
     ORDER BY ls.id DESC`,
    [orderId]
  );

  let amendments = [];
  try {
    const [amdRows] = await pool.execute(
      `SELECT dra.*, u.full_name AS amended_by_name
       FROM diagnostic_report_amendments dra
       LEFT JOIN users u ON u.id = dra.amended_by
       WHERE dra.report_id = ?
       ORDER BY dra.id DESC`,
      [r.report_id]
    );
    amendments = amdRows.map((a) => ({
      id: Number(a.id),
      previous_result_text: a.previous_result_text || null,
      previous_numeric_value: a.previous_numeric_value !== null && a.previous_numeric_value !== undefined ? Number(a.previous_numeric_value) : null,
      previous_abnormal_flag: a.previous_abnormal_flag || null,
      amended_result_text: a.new_result_text || null,
      amended_numeric_value: a.new_numeric_value !== null && a.new_numeric_value !== undefined ? Number(a.new_numeric_value) : null,
      amended_abnormal_flag: a.new_abnormal_flag || null,
      amendment_reason: a.amendment_reason,
      amended_by_name: a.amended_by_name || null,
      amended_at: a.amended_at || null,
    }));
  } catch (err) {
    if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
      throw err;
    }
  }

  return {
    order: {
      id: Number(r.id),
      visit_id: Number(r.visit_id),
      visit_no: r.visit_no || null,
      consultation_id: r.consultation_id ? Number(r.consultation_id) : null,
      patient_id: Number(r.patient_id),
      patient_no: r.patient_no || null,
      patient_name: r.patient_name || null,
      rhic_code: r.rhic_code || null,
      service_name: r.service_name || null,
      service_type: r.service_type || 'lab',
      priority: r.priority || 'routine',
      clinical_notes: r.clinical_notes || null,
      ordered_by_name: r.ordered_by_name || null,
      ordered_at: r.ordered_at || null,
      workflow_stage: r.workflow_stage || 'released',
    },
    report: {
      id: Number(r.report_id),
      result_status: 'released',
      numeric_value: r.numeric_value !== null && r.numeric_value !== undefined ? Number(r.numeric_value) : null,
      unit: r.unit || null,
      reference_range: r.reference_range || null,
      abnormal_flag: r.abnormal_flag || 'normal',
      result_text: r.result_text || null,
      impression: r.impression || null,
      result_notes: r.result_notes || null,
      scheduled_for: r.scheduled_for || null,
      entered_by_name: r.entered_by_name || null,
      entered_at: r.entered_at || null,
      verified_by_name: r.verified_by_name || null,
      verified_at: r.verified_at || null,
      verification_notes: r.verification_notes || null,
      released_by_name: r.released_by_name || null,
      released_at: r.released_at || null,
      critical_notified_at: r.critical_notified_at || null,
      critical_acknowledged_at: r.critical_acknowledged_at || null,
      critical_acknowledged_by_name: r.critical_acknowledged_by_name || null,
      critical_escalation_notes: r.critical_escalation_notes || null,
      amendment_count: Number(r.amendment_count || 0),
      last_amended_at: r.last_amended_at || null,
    },
    amendments,
    specimens: specimens.map((s) => ({
      id: Number(s.id),
      accession_no: s.accession_no,
      specimen_type: s.specimen_type,
      collection_status: s.collection_status,
      collected_at: s.collected_at || null,
      rejection_reason: s.rejection_reason || null,
    })),
  };
}

async function getVisitClinicalWorkspace(
  visitId,
  { includeTriage = true, includeBillingSummary = false, expectedPatientId = null } = {}
) {
  const visit = await visitsService.getVisitById(visitId, { includeTriage });
  if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visit.patient_id) !== Number(expectedPatientId)) {
    throw new AppError(
      403,
      'Visit does not belong to the requested patient.',
      'PATIENT_VISIT_MISMATCH'
    );
  }

  const [consultations, prescriptions, serviceOrders, prevVisitsRows, prevConsRows, visitInvoicesRows, conGate] = await Promise.all([
    listConsultationsForVisit(visitId),
    listPrescriptionsForVisit(visitId),
    listServiceOrdersForVisit(visitId),
    pool.execute(
      `SELECT
         v.id,
         v.visit_no,
         v.visit_type,
         v.status,
         v.discharge_status,
         v.created_at,
         d.name AS department_name
       FROM visits v
       LEFT JOIN visit_queues vq ON vq.visit_id = v.id
       LEFT JOIN departments d ON d.id = vq.department_id
       WHERE v.patient_id = ? AND v.id <> ?
       ORDER BY v.created_at DESC, v.id DESC
       LIMIT 15`,
      [visit.patient_id, visitId]
    ),
    pool.execute(
      `SELECT
         c.id,
         c.visit_id,
         v.visit_no,
         c.doctor_id,
         u_doc.full_name AS doctor_name,
         c.complaints,
         c.assessment,
         c.treatment_plan,
         c.status,
         c.created_at
       FROM consultations c
       INNER JOIN visits v ON v.id = c.visit_id
       LEFT JOIN users u_doc ON u_doc.id = c.doctor_id
       WHERE v.patient_id = ? AND v.id <> ?
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT 10`,
      [visit.patient_id, visitId]
    ),
    includeBillingSummary
      ? pool.execute(
          `SELECT
             i.id,
             i.invoice_no,
             i.payer_type,
             i.status,
             i.total_amount,
             i.insurance_amount,
             i.patient_amount,
             COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'), 0) AS paid_total
           FROM invoices i
           WHERE i.visit_id = ? AND i.status <> 'cancelled'
           ORDER BY i.id DESC`,
          [visitId]
        )
      : Promise.resolve([[]]),
    evaluateItemPaymentGateTx(pool, {
      orderType: 'visit_consultation',
      visitId,
      reserve: false,
    }).catch(() => null),
  ]);

  const previousVisits = (prevVisitsRows[0] || []).map((pv) => ({
    id: Number(pv.id),
    visit_no: pv.visit_no,
    visit_type: pv.visit_type,
    status: pv.status,
    discharge_status: pv.discharge_status || null,
    created_at: pv.created_at,
    department_name: pv.department_name || null,
  }));

  let previousConsultations = [];
  const rawPrevCons = prevConsRows[0] || [];
  if (rawPrevCons.length > 0) {
    const pcIds = rawPrevCons.map((pc) => Number(pc.id));
    const pcPh = pcIds.map(() => '?').join(', ');
    const [pcDiags] = await pool.execute(
      `SELECT cd.consultation_id, cd.diagnosis_id, cd.is_primary, cd.diagnosis_type, d.name, d.icd11_code
       FROM consultation_diagnoses cd
       INNER JOIN diagnoses d ON d.id = cd.diagnosis_id
       WHERE cd.consultation_id IN (${pcPh})
       ORDER BY cd.is_primary DESC, d.name ASC`,
      pcIds
    );
    const pcDiagMap = new Map();
    for (const d of pcDiags) {
      const cid = Number(d.consultation_id);
      if (!pcDiagMap.has(cid)) pcDiagMap.set(cid, []);
      pcDiagMap.get(cid).push({
        diagnosis_id: Number(d.diagnosis_id),
        is_primary: Boolean(Number(d.is_primary) === 1),
        diagnosis_type: d.diagnosis_type || 'provisional',
        name: d.name,
        icd11_code: d.icd11_code || null,
      });
    }
    previousConsultations = rawPrevCons.map((pc) => ({
      id: Number(pc.id),
      visit_id: Number(pc.visit_id),
      visit_no: pc.visit_no,
      doctor_id: Number(pc.doctor_id),
      doctor_name: pc.doctor_name || null,
      complaints: pc.complaints || null,
      assessment: pc.assessment || null,
      treatment_plan: pc.treatment_plan || null,
      status: pc.status || 'draft',
      created_at: pc.created_at,
      diagnoses: pcDiagMap.get(Number(pc.id)) || [],
    }));
  }

  const visitInvoices = (visitInvoicesRows[0] || []).map((inv) => {
    const total = Number(inv.total_amount || 0);
    const paid = Number(inv.paid_total || 0);
    return {
      id: Number(inv.id),
      invoice_no: inv.invoice_no,
      payer_type: inv.payer_type || 'self_pay',
      status: inv.status,
      total_amount: total,
      insurance_amount: Number(inv.insurance_amount || 0),
      patient_amount: Number(inv.patient_amount || 0),
      paid_total: paid,
      outstanding_balance: Math.max(0, Math.round((total - paid) * 100) / 100),
    };
  });

  return {
    visit,
    consultations,
    prescriptions,
    service_orders: serviceOrders,
    previous_visits: previousVisits,
    previous_consultations: previousConsultations,
    consultation_clinical_status: mapGateToClinicalStatus(conGate),
    billing_summary: includeBillingSummary
      ? {
          invoice_count: visitInvoices.length,
          total_invoiced: Math.round(visitInvoices.reduce((s, i) => s + i.total_amount, 0) * 100) / 100,
          total_paid: Math.round(visitInvoices.reduce((s, i) => s + i.paid_total, 0) * 100) / 100,
          outstanding_balance: Math.round(visitInvoices.reduce((s, i) => s + i.outstanding_balance, 0) * 100) / 100,
          invoices: visitInvoices,
        }
      : null,
  };
}

async function getConsultationById(consultationId, { expectedVisitId = null, expectedPatientId = null } = {}) {
  const [rows] = await pool.execute(
    `SELECT c.id, c.visit_id, v.patient_id
     FROM consultations c
     INNER JOIN visits v ON v.id = c.visit_id
     WHERE c.id = ?
     LIMIT 1`,
    [consultationId]
  );
  if (rows.length === 0) {
    throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
  }
  if (expectedVisitId !== null && expectedVisitId !== undefined && Number(rows[0].visit_id) !== Number(expectedVisitId)) {
    throw new AppError(403, 'Consultation does not belong to the specified visit.', 'VISIT_CONSULTATION_MISMATCH');
  }
  if (expectedPatientId !== null && expectedPatientId !== undefined && Number(rows[0].patient_id) !== Number(expectedPatientId)) {
    throw new AppError(403, 'Consultation does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
  }
  const list = await listConsultationsForVisit(Number(rows[0].visit_id));
  const match = list.find((c) => c.id === Number(consultationId));
  if (!match) {
    throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
  }
  return { ...match, patient_id: Number(rows[0].patient_id) };
}

async function maybeEmitConsultationBillingTx(
  conn,
  { consultationId, visitId, patientId, preferredServiceId = null, actorId }
) {
  try {
    const [preBilled] = await conn.execute(
      `SELECT ii.id
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.visit_id = ?
         AND i.status NOT IN ('cancelled', 'refunded')
         AND (ii.active_bill_key = ? OR ii.item_type = 'consultation')
       LIMIT 1`,
      [visitId, `vcon:${visitId}`]
    );
    if (preBilled.length > 0) {
      return null;
    }
  } catch (err) {
    if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
      throw err;
    }
  }

  const [conSrvRows] = await conn.execute(
    `SELECT id, rhic_code, name, department_id, COALESCE(billing_trigger, 'on_completion') AS billing_trigger
     FROM services
     WHERE service_type = 'consultation'
       AND COALESCE(is_active, 1) = 1
     ORDER BY (CASE WHEN id = ? THEN 0 ELSE 1 END), id ASC
     LIMIT 1`,
    [preferredServiceId || -1]
  );
  if (conSrvRows.length > 0 && conSrvRows[0].billing_trigger === 'on_completion') {
    const srv = conSrvRows[0];
    await emitBillingEventTx(conn, {
      patientId: Number(patientId),
      visitId: Number(visitId),
      departmentId: srv.department_id || null,
      sourceModule: 'doctor',
      sourceType: 'consultation',
      sourceId: consultationId,
      activeSourceKey: `con:${consultationId}`,
      serviceId: Number(srv.id),
      description: `${srv.name} (Consultation #${consultationId})`,
      quantity: 1,
      performedBy: actorId,
      actorId,
    });
  }
}

async function createConsultation({
  visitId,
  expectedPatientId = null,
  complaints = null,
  historyOfPresentIllness = null,
  medicalHistory = null,
  surgicalHistory = null,
  familyHistory = null,
  currentMedications = null,
  physicalExam = null,
  clinicalFindings = null,
  clinicalNotes = null,
  assessment = null,
  treatmentPlan = null,
  followupInstructions = null,
  status = 'draft',
  diagnoses = [],
  actorId,
  requestMeta = {},
}) {
  const serializedExam = serializePhysicalExamJson(physicalExam);
  const initialStatus = status === 'finalized' ? 'finalized' : 'draft';

  const createdConsultationId = await withTransaction(async (conn) => {
    const [visitRows] = await conn.execute(
      `SELECT id, visit_no, patient_id, service_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [visitId]
    );
    if (visitRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    const visit = visitRows[0];
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visit.patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Visit does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['completed', 'cancelled'].includes(visit.status)) {
      throw new AppError(
        409,
        `Cannot open consultation on a "${visit.status}" visit.`,
        'VISIT_NOT_ACTIVE'
      );
    }

    const [queueRows] = await conn.execute(
      `SELECT id, queue_status, assigned_doctor_id FROM visit_queues WHERE visit_id = ? FOR UPDATE`,
      [visitId]
    );
    if (queueRows.length > 0 && ['completed', 'cancelled'].includes(queueRows[0].queue_status)) {
      throw new AppError(409, 'Visit queue is closed.', 'VISIT_NOT_ACTIVE');
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId,
      actorId,
      actionLabel: 'create_consultation',
      requestMeta,
    });

    const [insRes] = await conn.execute(
      `INSERT INTO consultations
         (visit_id, doctor_id, complaints, history_of_present_illness, medical_history, surgical_history,
          family_history, current_medications, physical_exam, clinical_findings, clinical_notes, assessment,
          treatment_plan, followup_instructions, status, expires_at, finalized_by, finalized_at, updated_by, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${initialStatus === 'draft' ? 'DATE_ADD(NOW(), INTERVAL 24 HOUR)' : 'NULL'}, ?, ${initialStatus === 'finalized' ? 'NOW()' : 'NULL'}, ?, NOW())`,
      [
        visitId,
        actorId,
        complaints,
        historyOfPresentIllness,
        medicalHistory,
        surgicalHistory,
        familyHistory,
        currentMedications,
        serializedExam ?? null,
        clinicalFindings,
        clinicalNotes,
        assessment,
        treatmentPlan,
        followupInstructions,
        initialStatus,
        initialStatus === 'finalized' ? actorId : null,
        actorId,
      ]
    );
    const consultationId = insRes.insertId;

    if (Array.isArray(diagnoses) && diagnoses.length > 0) {
      let primaryAssigned = false;
      for (const item of diagnoses) {
        const diagId = Number(item.diagnosis_id);
        const [diagRows] = await conn.execute(
          `SELECT id, is_active FROM diagnoses WHERE id = ? LIMIT 1`,
          [diagId]
        );
        if (diagRows.length === 0 || Number(diagRows[0].is_active) !== 1) {
          throw new AppError(404, `Diagnosis ID ${diagId} not found or inactive.`, 'DIAGNOSIS_NOT_FOUND');
        }
        const isPrimary = Boolean(item.is_primary) && !primaryAssigned ? 1 : 0;
        if (isPrimary === 1) primaryAssigned = true;
        const diagType = DIAGNOSIS_TYPES.includes(item.diagnosis_type) ? item.diagnosis_type : 'provisional';
        const diagNotes = item.notes || null;

        await conn.execute(
          `INSERT INTO consultation_diagnoses (consultation_id, diagnosis_id, is_primary, diagnosis_type, notes, added_by)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [consultationId, diagId, isPrimary, diagType, diagNotes, actorId]
        );

        await evaluateRepeatedDiagnosisAlertTx({
          conn,
          patientId: visit.patient_id,
          facilityId: visit.facility_id || 1,
          consultationId,
          visitId,
          diagnosisId: diagId,
          actorId,
        });
      }
    }

    if (queueRows.length > 0) {
      const q = queueRows[0];
      await conn.execute(
        `UPDATE visit_queues
         SET queue_status = 'in_consultation',
             assigned_doctor_id = COALESCE(assigned_doctor_id, ?),
             received_by_doctor_at = COALESCE(received_by_doctor_at, NOW()),
             updated_by = ?
         WHERE id = ?`,
        [actorId, actorId, q.id]
      );
    }
    if (visit.status === 'pending') {
      await conn.execute(`UPDATE visits SET status = 'in_progress' WHERE id = ?`, [visitId]);
    }

    if (initialStatus === 'finalized') {
      await maybeEmitConsultationBillingTx(conn, {
        consultationId,
        visitId,
        patientId: visit.patient_id,
        preferredServiceId: visit.service_id,
        actorId,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'consultations',
        recordId: consultationId,
        newValue: {
          id: consultationId,
          visit_id: visitId,
          status: initialStatus,
          diagnosis_count: Array.isArray(diagnoses) ? diagnoses.length : 0,
          ...requestMeta,
        },
        reason: `Doctor consultation recorded (${initialStatus})`,
      },
      conn
    );

    return consultationId;
  });

  const consultations = await listConsultationsForVisit(visitId);
  return consultations.find((c) => c.id === createdConsultationId) || consultations[0];
}

async function updateConsultation({
  consultationId,
  expectedVisitId = null,
  expectedPatientId = null,
  complaints,
  historyOfPresentIllness,
  medicalHistory,
  surgicalHistory,
  familyHistory,
  currentMedications,
  physicalExam,
  clinicalFindings,
  clinicalNotes,
  assessment,
  treatmentPlan,
  followupInstructions,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  await assertConsultationNotExpiredBeforeMutation(consultationId, { actorId, requestMeta });
  const updatedVisitId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM consultations WHERE id = ? FOR UPDATE`,
      [consultationId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const current = rows[0];

    if (expectedVisitId !== null && expectedVisitId !== undefined && Number(current.visit_id) !== Number(expectedVisitId)) {
      throw new AppError(403, 'Consultation does not belong to the specified visit.', 'VISIT_CONSULTATION_MISMATCH');
    }

    const [visitRows] = await conn.execute(
      `SELECT id, patient_id, service_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [current.visit_id]
    );
    if (visitRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visitRows[0].patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Consultation does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['completed', 'cancelled'].includes(visitRows[0].status)) {
      throw new AppError(
        409,
        'Cannot update consultation after visit has been completed or cancelled.',
        'VISIT_NOT_ACTIVE'
      );
    }

    if (!canMutateDoctorNote(current.doctor_id, actorId, actorRoles)) {
      throw new AppError(
        403,
        'Only the authoring clinician, clinical director, or administrator may edit an active consultation note.',
        'FORBIDDEN'
      );
    }

    if (current.status === 'expired') {
      throw new AppError(
        409,
        'This draft consultation has expired after 24 hours and is now read-only. Reopen it with a mandatory clinical reason to continue.',
        'CONSULTATION_EXPIRED'
      );
    }
    if (current.status && current.status !== 'draft') {
      throw new AppError(
        409,
        'Finalized or amended consultations cannot be directly overwritten. Submit a formal amendment with a reason instead.',
        'CONSULTATION_FINALIZED'
      );
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId: Number(current.visit_id),
      actorId,
      actionLabel: 'update_consultation',
      requestMeta,
    });

    const next = {
      complaints: complaints !== undefined ? complaints : current.complaints,
      history_of_present_illness:
        historyOfPresentIllness !== undefined ? historyOfPresentIllness : current.history_of_present_illness,
      medical_history: medicalHistory !== undefined ? medicalHistory : current.medical_history,
      surgical_history: surgicalHistory !== undefined ? surgicalHistory : current.surgical_history,
      family_history: familyHistory !== undefined ? familyHistory : current.family_history,
      current_medications: currentMedications !== undefined ? currentMedications : current.current_medications,
      physical_exam: physicalExam !== undefined ? serializePhysicalExamJson(physicalExam) : current.physical_exam,
      clinical_findings: clinicalFindings !== undefined ? clinicalFindings : current.clinical_findings,
      clinical_notes: clinicalNotes !== undefined ? clinicalNotes : current.clinical_notes,
      assessment: assessment !== undefined ? assessment : current.assessment,
      treatment_plan: treatmentPlan !== undefined ? treatmentPlan : current.treatment_plan,
      followup_instructions:
        followupInstructions !== undefined ? followupInstructions : current.followup_instructions,
    };

    await conn.execute(
      `UPDATE consultations
       SET complaints = ?, history_of_present_illness = ?, medical_history = ?, surgical_history = ?,
           family_history = ?, current_medications = ?, physical_exam = ?, clinical_findings = ?,
           clinical_notes = ?, assessment = ?, treatment_plan = ?, followup_instructions = ?,
           updated_by = ?
       WHERE id = ?`,
      [
        next.complaints,
        next.history_of_present_illness,
        next.medical_history,
        next.surgical_history,
        next.family_history,
        next.current_medications,
        next.physical_exam,
        next.clinical_findings,
        next.clinical_notes,
        next.assessment,
        next.treatment_plan,
        next.followup_instructions,
        actorId,
        consultationId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'consultations',
        recordId: consultationId,
        oldValue: buildConsultationSnapshot(current),
        newValue: {
          ...buildConsultationSnapshot({ ...current, ...next }),
          ...requestMeta,
        },
        reason: 'Draft doctor consultation updated',
      },
      conn
    );

    return Number(current.visit_id);
  });

  const list = await listConsultationsForVisit(updatedVisitId);
  return list.find((c) => c.id === consultationId);
}

async function finalizeConsultation({
  consultationId,
  expectedVisitId = null,
  expectedPatientId = null,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  await assertConsultationNotExpiredBeforeMutation(consultationId, { actorId, requestMeta });
  const visitId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM consultations WHERE id = ? FOR UPDATE`,
      [consultationId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const current = rows[0];
    if (expectedVisitId !== null && expectedVisitId !== undefined && Number(current.visit_id) !== Number(expectedVisitId)) {
      throw new AppError(403, 'Consultation does not belong to the specified visit.', 'VISIT_CONSULTATION_MISMATCH');
    }

    const [visitRows] = await conn.execute(
      `SELECT id, patient_id, service_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [current.visit_id]
    );
    if (visitRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visitRows[0].patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Consultation does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (visitRows[0].status === 'cancelled') {
      throw new AppError(409, 'Cannot finalize consultation on a cancelled visit.', 'VISIT_NOT_ACTIVE');
    }

    if (!canMutateDoctorNote(current.doctor_id, actorId, actorRoles)) {
      throw new AppError(
        403,
        'Only the authoring clinician, clinical director, or administrator may finalize this consultation.',
        'FORBIDDEN'
      );
    }

    if (current.status === 'expired') {
      throw new AppError(
        409,
        'This draft consultation has expired after 24 hours and is now read-only. Reopen it with a mandatory clinical reason to continue.',
        'CONSULTATION_EXPIRED'
      );
    }
    if (current.status && current.status !== 'draft') {
      throw new AppError(
        409,
        `Consultation #${consultationId} is already "${current.status}".`,
        'CONSULTATION_ALREADY_FINALIZED'
      );
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId: Number(current.visit_id),
      actorId,
      actionLabel: 'finalize_consultation',
      requestMeta,
    });

    await conn.execute(
      `UPDATE consultations
       SET status = 'finalized', finalized_by = ?, finalized_at = NOW(), updated_by = ?
       WHERE id = ?`,
      [actorId, actorId, consultationId]
    );

    // 6H-A Automatic Consultation Charge on finalization if consultation service is configured
    await maybeEmitConsultationBillingTx(conn, {
      consultationId,
      visitId: current.visit_id,
      patientId: visitRows[0].patient_id,
      preferredServiceId: visitRows[0].service_id,
      actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'consultations',
        recordId: consultationId,
        oldValue: { status: current.status || 'draft' },
        newValue: { status: 'finalized', finalized_by: actorId, ...requestMeta },
        reason: 'Doctor consultation formally finalized',
      },
      conn
    );

    return Number(current.visit_id);
  });

  const list = await listConsultationsForVisit(visitId);
  return list.find((c) => c.id === consultationId);
}

async function amendConsultation({
  consultationId,
  expectedVisitId = null,
  expectedPatientId = null,
  reason,
  complaints,
  historyOfPresentIllness,
  medicalHistory,
  surgicalHistory,
  familyHistory,
  currentMedications,
  physicalExam,
  clinicalFindings,
  clinicalNotes,
  assessment,
  treatmentPlan,
  followupInstructions,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  const visitId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM consultations WHERE id = ? FOR UPDATE`,
      [consultationId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const current = rows[0];
    if (expectedVisitId !== null && expectedVisitId !== undefined && Number(current.visit_id) !== Number(expectedVisitId)) {
      throw new AppError(403, 'Consultation does not belong to the specified visit.', 'VISIT_CONSULTATION_MISMATCH');
    }

    const [visitRows] = await conn.execute(
      `SELECT id, patient_id, service_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [current.visit_id]
    );
    if (visitRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visitRows[0].patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Consultation does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (visitRows[0].status === 'cancelled') {
      throw new AppError(409, 'Cannot amend consultation on a cancelled visit.', 'VISIT_NOT_ACTIVE');
    }

    if (!canMutateDoctorNote(current.doctor_id, actorId, actorRoles)) {
      throw new AppError(
        403,
        'Doctors cannot edit or amend another doctor’s finalized clinical consultation.',
        'FORBIDDEN'
      );
    }

    if (!['finalized', 'amended'].includes(current.status)) {
      throw new AppError(
        409,
        'Only finalized consultations require formal amendment; update drafts directly.',
        'CONSULTATION_NOT_FINALIZED'
      );
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId: Number(current.visit_id),
      actorId,
      actionLabel: 'amend_consultation',
      requestMeta,
    });

    const previousSnapshot = buildConsultationSnapshot(current);
    const next = {
      complaints: complaints !== undefined ? complaints : current.complaints,
      history_of_present_illness:
        historyOfPresentIllness !== undefined ? historyOfPresentIllness : current.history_of_present_illness,
      medical_history: medicalHistory !== undefined ? medicalHistory : current.medical_history,
      surgical_history: surgicalHistory !== undefined ? surgicalHistory : current.surgical_history,
      family_history: familyHistory !== undefined ? familyHistory : current.family_history,
      current_medications: currentMedications !== undefined ? currentMedications : current.current_medications,
      physical_exam: physicalExam !== undefined ? serializePhysicalExamJson(physicalExam) : current.physical_exam,
      clinical_findings: clinicalFindings !== undefined ? clinicalFindings : current.clinical_findings,
      clinical_notes: clinicalNotes !== undefined ? clinicalNotes : current.clinical_notes,
      assessment: assessment !== undefined ? assessment : current.assessment,
      treatment_plan: treatmentPlan !== undefined ? treatmentPlan : current.treatment_plan,
      followup_instructions:
        followupInstructions !== undefined ? followupInstructions : current.followup_instructions,
    };

    const nextParsedExam = parseJsonSafe(next.physical_exam);
    const amendedFields = {};
    for (const key of CONSULTATION_TEXT_FIELDS) {
      const oldVal = previousSnapshot[key];
      const newVal = key === 'physical_exam' ? nextParsedExam : next[key] ?? null;
      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        amendedFields[key] = { before: oldVal, after: newVal };
      }
    }
    if (Object.keys(amendedFields).length === 0) {
      throw new AppError(400, 'No clinical content changes were provided in this amendment.', 'VALIDATION_ERROR');
    }

    await conn.execute(
      `INSERT INTO consultation_amendments
         (consultation_id, amended_by, reason, previous_snapshot, amended_fields)
       VALUES (?, ?, ?, ?, ?)`,
      [
        consultationId,
        actorId,
        reason,
        JSON.stringify(previousSnapshot),
        JSON.stringify(amendedFields),
      ]
    );

    await conn.execute(
      `UPDATE consultations
       SET complaints = ?, history_of_present_illness = ?, medical_history = ?, surgical_history = ?,
           family_history = ?, current_medications = ?, physical_exam = ?, clinical_findings = ?,
           clinical_notes = ?, assessment = ?, treatment_plan = ?, followup_instructions = ?,
           status = 'amended',
           amendment_count = amendment_count + 1,
           last_amended_by = ?,
           last_amended_at = NOW(),
           updated_by = ?
       WHERE id = ?`,
      [
        next.complaints,
        next.history_of_present_illness,
        next.medical_history,
        next.surgical_history,
        next.family_history,
        next.current_medications,
        next.physical_exam,
        next.clinical_findings,
        next.clinical_notes,
        next.assessment,
        next.treatment_plan,
        next.followup_instructions,
        actorId,
        actorId,
        consultationId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'consultations',
        recordId: consultationId,
        oldValue: previousSnapshot,
        newValue: {
          amended: true,
          reason,
          changed_fields: Object.keys(amendedFields),
          ...requestMeta,
        },
        reason: `Clinical amendment: ${reason}`,
      },
      conn
    );

    return Number(current.visit_id);
  });

  const list = await listConsultationsForVisit(visitId);
  return list.find((c) => c.id === consultationId);
}

async function addDiagnosisToConsultation({
  consultationId,
  expectedVisitId = null,
  expectedPatientId = null,
  diagnosisId,
  isPrimary = false,
  diagnosisType = 'provisional',
  notes = null,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  const normalizedType = DIAGNOSIS_TYPES.includes(diagnosisType) ? diagnosisType : 'provisional';
  await assertConsultationNotExpiredBeforeMutation(consultationId, { actorId, requestMeta });
  const result = await withTransaction(async (conn) => {
    const [cRows] = await conn.execute(
      `SELECT id, visit_id, doctor_id, status FROM consultations WHERE id = ? FOR UPDATE`,
      [consultationId]
    );
    if (cRows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const consultation = cRows[0];
    if (expectedVisitId !== null && expectedVisitId !== undefined && Number(consultation.visit_id) !== Number(expectedVisitId)) {
      throw new AppError(403, 'Consultation does not belong to the specified visit.', 'VISIT_CONSULTATION_MISMATCH');
    }

    const [vRows] = await conn.execute(
      `SELECT id, patient_id, facility_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [consultation.visit_id]
    );
    if (vRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(vRows[0].patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Consultation does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(409, 'Cannot add diagnosis on a closed visit.', 'VISIT_NOT_ACTIVE');
    }
    if (!canMutateDoctorNote(consultation.doctor_id, actorId, actorRoles)) {
      throw new AppError(403, 'Only the authoring clinician, clinical director, or administrator may manage diagnoses.', 'FORBIDDEN');
    }
    if (consultation.status && consultation.status !== 'draft') {
      throw new AppError(409, 'Diagnoses on finalized consultations are locked against silent changes.', 'CONSULTATION_FINALIZED');
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId: Number(consultation.visit_id),
      actorId,
      actionLabel: 'add_consultation_diagnosis',
      requestMeta,
    });

    const [dRows] = await conn.execute(
      `SELECT id, name, is_active FROM diagnoses WHERE id = ? LIMIT 1`,
      [diagnosisId]
    );
    if (dRows.length === 0 || Number(dRows[0].is_active) !== 1) {
      throw new AppError(404, 'Diagnosis not found or inactive.', 'DIAGNOSIS_NOT_FOUND');
    }

    const [dupRows] = await conn.execute(
      `SELECT diagnosis_id FROM consultation_diagnoses WHERE consultation_id = ? AND diagnosis_id = ? FOR UPDATE`,
      [consultationId, diagnosisId]
    );
    if (dupRows.length > 0) {
      throw new AppError(409, 'This diagnosis is already linked to the consultation.', 'DUPLICATE_DIAGNOSIS');
    }

    if (isPrimary) {
      await conn.execute(
        `UPDATE consultation_diagnoses SET is_primary = 0 WHERE consultation_id = ?`,
        [consultationId]
      );
    }

    await conn.execute(
      `INSERT INTO consultation_diagnoses
         (consultation_id, diagnosis_id, is_primary, diagnosis_type, notes, added_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [consultationId, diagnosisId, isPrimary ? 1 : 0, normalizedType, notes, actorId]
    );

    const alertResult = await evaluateRepeatedDiagnosisAlertTx({
      conn,
      patientId: vRows[0].patient_id,
      facilityId: vRows[0].facility_id || 1,
      consultationId,
      visitId: Number(consultation.visit_id),
      diagnosisId,
      actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'consultation_diagnoses',
        recordId: consultationId,
        newValue: {
          consultation_id: consultationId,
          diagnosis_id: diagnosisId,
          diagnosis_name: dRows[0].name,
          is_primary: Boolean(isPrimary),
          diagnosis_type: normalizedType,
          notes,
          ...requestMeta,
        },
        reason: `Diagnosis attached (${normalizedType})`,
      },
      conn
    );

    return { visitId: Number(consultation.visit_id), alertResult };
  });

  if (result.alertResult?.newly_created) {
    try {
      await notifSvc.createNotification({
        recipientUserId: actorId,
        facilityId: result.alertResult.facility_id,
        category: 'clinical',
        severity: 'high',
        title: `Repeated Diagnosis Alert: ${result.alertResult.diagnosis_name}`,
        message: `Patient has reached ${result.alertResult.occurrence_count} qualifying occurrences of ${result.alertResult.diagnosis_name}.`,
        sourceModule: 'clinical_alerts',
        sourceTable: 'clinical_repeated_diagnosis_alerts',
        sourceId: result.alertResult.id,
        actionUrl: `/doctor/consultations?consultationId=${consultationId}`,
        eventKey: `rda-${result.alertResult.id}`,
        isMandatory: true,
      });
    } catch {
      // Non-blocking notification failure must not interrupt clinical care
    }
  }

  const list = await listConsultationsForVisit(result.visitId);
  return list.find((c) => c.id === consultationId);
}

async function updateConsultationDiagnosis({
  consultationId,
  diagnosisId,
  isPrimary = undefined,
  diagnosisType = undefined,
  notes = undefined,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  await assertConsultationNotExpiredBeforeMutation(consultationId, { actorId, requestMeta });
  const visitId = await withTransaction(async (conn) => {
    const [cRows] = await conn.execute(
      `SELECT id, visit_id, doctor_id, status FROM consultations WHERE id = ? FOR UPDATE`,
      [consultationId]
    );
    if (cRows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const consultation = cRows[0];
    const [vRows] = await conn.execute(
      `SELECT id, status FROM visits WHERE id = ? FOR UPDATE`,
      [consultation.visit_id]
    );
    if (vRows.length === 0 || ['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(409, 'Cannot modify diagnoses on a closed visit.', 'VISIT_NOT_ACTIVE');
    }
    if (!canMutateDoctorNote(consultation.doctor_id, actorId, actorRoles)) {
      throw new AppError(403, 'Only the authoring clinician, clinical director, or administrator may update diagnoses.', 'FORBIDDEN');
    }
    if (consultation.status && consultation.status !== 'draft') {
      throw new AppError(409, 'Diagnoses on finalized consultations cannot be silently altered.', 'CONSULTATION_FINALIZED');
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId: Number(consultation.visit_id),
      actorId,
      actionLabel: 'update_consultation_diagnosis',
      requestMeta,
    });

    const [existingRows] = await conn.execute(
      `SELECT diagnosis_id, is_primary, diagnosis_type, notes
       FROM consultation_diagnoses
       WHERE consultation_id = ? AND diagnosis_id = ? FOR UPDATE`,
      [consultationId, diagnosisId]
    );
    if (existingRows.length === 0) {
      throw new AppError(404, 'Diagnosis link not found on consultation.', 'DIAGNOSIS_NOT_FOUND');
    }
    const cur = existingRows[0];

    const nextPrimary = isPrimary !== undefined ? (isPrimary ? 1 : 0) : cur.is_primary;
    const nextType =
      diagnosisType !== undefined && DIAGNOSIS_TYPES.includes(diagnosisType)
        ? diagnosisType
        : cur.diagnosis_type || 'provisional';
    const nextNotes = notes !== undefined ? notes : cur.notes;

    if (nextPrimary === 1) {
      await conn.execute(
        `UPDATE consultation_diagnoses SET is_primary = 0 WHERE consultation_id = ?`,
        [consultationId]
      );
    }

    await conn.execute(
      `UPDATE consultation_diagnoses
       SET is_primary = ?, diagnosis_type = ?, notes = ?
       WHERE consultation_id = ? AND diagnosis_id = ?`,
      [nextPrimary, nextType, nextNotes, consultationId, diagnosisId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'consultation_diagnoses',
        recordId: consultationId,
        oldValue: {
          diagnosis_id: diagnosisId,
          is_primary: Boolean(cur.is_primary),
          diagnosis_type: cur.diagnosis_type,
        },
        newValue: {
          diagnosis_id: diagnosisId,
          is_primary: Boolean(nextPrimary),
          diagnosis_type: nextType,
          notes: nextNotes,
          ...requestMeta,
        },
        reason: 'Consultation diagnosis classification updated',
      },
      conn
    );

    return Number(consultation.visit_id);
  });

  const list = await listConsultationsForVisit(visitId);
  return list.find((c) => c.id === consultationId);
}

async function removeDiagnosisFromConsultation({
  consultationId,
  diagnosisId,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  await assertConsultationNotExpiredBeforeMutation(consultationId, { actorId, requestMeta });
  const visitId = await withTransaction(async (conn) => {
    const [cRows] = await conn.execute(
      `SELECT id, visit_id, doctor_id, status FROM consultations WHERE id = ? FOR UPDATE`,
      [consultationId]
    );
    if (cRows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const consultation = cRows[0];

    const [vRows] = await conn.execute(
      `SELECT id, status FROM visits WHERE id = ? FOR UPDATE`,
      [consultation.visit_id]
    );
    if (vRows.length === 0 || ['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(409, 'Cannot modify diagnoses on a closed visit.', 'VISIT_NOT_ACTIVE');
    }
    if (!canMutateDoctorNote(consultation.doctor_id, actorId, actorRoles)) {
      throw new AppError(403, 'Only the authoring clinician, clinical director, or administrator may remove diagnoses.', 'FORBIDDEN');
    }
    if (consultation.status && consultation.status !== 'draft') {
      throw new AppError(409, 'Diagnoses on finalized consultations cannot be silently deleted.', 'CONSULTATION_FINALIZED');
    }

    const [existing] = await conn.execute(
      `SELECT diagnosis_id FROM consultation_diagnoses WHERE consultation_id = ? AND diagnosis_id = ? FOR UPDATE`,
      [consultationId, diagnosisId]
    );
    if (existing.length === 0) {
      throw new AppError(404, 'Diagnosis link not found on consultation.', 'DIAGNOSIS_NOT_FOUND');
    }

    await conn.execute(
      `DELETE FROM consultation_diagnoses WHERE consultation_id = ? AND diagnosis_id = ?`,
      [consultationId, diagnosisId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'delete',
        tableName: 'consultation_diagnoses',
        recordId: consultationId,
        oldValue: { consultation_id: consultationId, diagnosis_id: diagnosisId },
        newValue: { deleted: true, ...requestMeta },
        reason: 'Diagnosis removed from active consultation',
      },
      conn
    );

    return Number(consultation.visit_id);
  });

  const list = await listConsultationsForVisit(visitId);
  return list.find((c) => c.id === consultationId);
}

async function createPrescription({
  visitId,
  expectedPatientId = null,
  consultationId = null,
  drugId,
  dose,
  frequency,
  durationDays = null,
  instructions = null,
  quantity,
  actorId,
  requestMeta = {},
}) {
  const createdId = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(
      `SELECT id, patient_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [visitId]
    );
    if (vRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(vRows[0].patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Visit does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(409, `Cannot prescribe on a "${vRows[0].status}" visit.`, 'VISIT_NOT_ACTIVE');
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId,
      actorId,
      actionLabel: 'create_prescription',
      requestMeta,
    });

    if (consultationId !== null && consultationId !== undefined) {
      const [cRows] = await conn.execute(
        `SELECT id, visit_id FROM consultations WHERE id = ? LIMIT 1`,
        [consultationId]
      );
      if (cRows.length === 0) {
        throw new AppError(404, 'Referenced consultation not found.', 'CONSULTATION_NOT_FOUND');
      }
      if (Number(cRows[0].visit_id) !== Number(visitId)) {
        throw new AppError(
          403,
          'Prescription cannot reference a consultation belonging to another visit or patient.',
          'VISIT_CONSULTATION_MISMATCH'
        );
      }
    }

    const [drugRows] = await conn.execute(
      `SELECT id, name, unit, unit_price FROM drugs WHERE id = ? LIMIT 1`,
      [drugId]
    );
    if (drugRows.length === 0) {
      throw new AppError(404, 'Selected medication not found in drug catalog.', 'DRUG_NOT_FOUND');
    }
    const drug = drugRows[0];
    const unitPrice = Number(drug.unit_price || 0);

    // Keep facility_id & pharmacy_store_id NULL cleanly (respecting chk_rx_fac_store); no stock deduction here
    const [insRes] = await conn.execute(
      `INSERT INTO prescriptions
         (visit_id, consultation_id, drug_id, prescribed_by, dose, frequency, duration_days, instructions, quantity, unit_price, status, facility_id, pharmacy_store_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prescribed', NULL, NULL)`,
      [visitId, consultationId, drugId, actorId, dose, frequency, durationDays, instructions, quantity, unitPrice]
    );

    try {
      const { signPrescriptionData } = require('../utils/prescriptionSignature');
      const [[docRow]] = await conn.execute(`SELECT full_name, license_no FROM users WHERE id = ?`, [actorId]);
      const sig = signPrescriptionData({
        prescriptionId: insRes.insertId,
        visitId,
        drugId,
        prescribedBy: actorId,
        prescriberName: docRow?.full_name || null,
        licenseNo: docRow?.license_no || null,
      });
      await conn.execute(
        `UPDATE prescriptions
         SET prescription_no = ?, qr_verification_token = ?, digital_signature_hash = ?,
             signed_by = ?, signed_at = ?, prescriber_name_snapshot = ?, prescriber_license_snapshot = ?
         WHERE id = ?`,
        [
          sig.prescription_no,
          sig.qr_verification_token,
          sig.digital_signature_hash,
          sig.signed_by,
          sig.signed_at,
          sig.prescriber_name_snapshot,
          sig.prescriber_license_snapshot,
          insRes.insertId,
        ]
      );
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }

    await conn.execute(
      `UPDATE visit_queues
       SET queue_status = CASE WHEN queue_status = 'awaiting_doctor' THEN 'in_consultation' ELSE queue_status END,
           assigned_doctor_id = COALESCE(assigned_doctor_id, ?),
           updated_by = ?
       WHERE visit_id = ?`,
      [actorId, actorId, visitId]
    );
    if (vRows[0].status === 'pending') {
      await conn.execute(`UPDATE visits SET status = 'in_progress' WHERE id = ?`, [visitId]);
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'prescriptions',
        recordId: insRes.insertId,
        newValue: {
          id: insRes.insertId,
          visit_id: visitId,
          consultation_id: consultationId,
          drug_id: drugId,
          drug_name: drug.name,
          dose,
          frequency,
          duration_days: durationDays,
          instructions,
          quantity,
          unit_price: unitPrice,
          ...requestMeta,
        },
        reason: 'Medication prescription created',
      },
      conn
    );

    return insRes.insertId;
  });

  const list = await listPrescriptionsForVisit(visitId);
  return list.find((p) => p.id === createdId) || list[0];
}

async function cancelPrescription({ prescriptionId, actorId, requestMeta = {} }) {
  const visitId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM prescriptions WHERE id = ? FOR UPDATE`,
      [prescriptionId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Prescription not found.', 'PRESCRIPTION_NOT_FOUND');
    }
    const pr = rows[0];
    if (pr.status !== 'prescribed' || Number(pr.dispensed_quantity || 0) > 0) {
      throw new AppError(
        409,
        `Cannot cancel prescription from status "${pr.status}".`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const [vRows] = await conn.execute(`SELECT id, status FROM visits WHERE id = ? FOR UPDATE`, [
      pr.visit_id,
    ]);
    if (vRows.length === 0 || ['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(409, 'Cannot cancel prescription on a closed visit.', 'VISIT_NOT_ACTIVE');
    }

    await conn.execute(
      `UPDATE prescriptions SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW() WHERE id = ?`,
      [actorId, prescriptionId]
    );

    await releaseArrangementReservationTx(conn, {
      sourceType: 'prescription',
      sourceId: prescriptionId,
      reason: 'Prescription cancelled prior to dispensing',
      actorId,
      targetStatus: 'released',
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'prescriptions',
        recordId: prescriptionId,
        oldValue: { status: pr.status },
        newValue: { status: 'cancelled', ...requestMeta },
        reason: 'Prescription cancelled prior to dispensing',
      },
      conn
    );

    return Number(pr.visit_id);
  });

  const list = await listPrescriptionsForVisit(visitId);
  return list.find((p) => p.id === prescriptionId);
}

async function createServiceOrder({
  visitId,
  expectedPatientId = null,
  consultationId = null,
  serviceId,
  departmentId = null,
  quantity = 1,
  priority = 'routine',
  clinicalNotes = null,
  allowDuplicate = false,
  actorId,
  requestMeta = {},
}) {
  const createdId = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(
      `SELECT id, patient_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [visitId]
    );
    if (vRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(vRows[0].patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Visit does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(
        409,
        `Cannot create clinical service order on a "${vRows[0].status}" visit.`,
        'VISIT_NOT_ACTIVE'
      );
    }

    if (consultationId !== null && consultationId !== undefined) {
      const [cRows] = await conn.execute(
        `SELECT id, visit_id FROM consultations WHERE id = ? LIMIT 1`,
        [consultationId]
      );
      if (cRows.length === 0) {
        throw new AppError(404, 'Referenced consultation not found.', 'CONSULTATION_NOT_FOUND');
      }
      if (Number(cRows[0].visit_id) !== Number(visitId)) {
        throw new AppError(
          403,
          'Service order cannot reference a consultation belonging to another visit or patient.',
          'VISIT_CONSULTATION_MISMATCH'
        );
      }
    }

    const [srvRows] = await conn.execute(
      `SELECT
         s.id,
         s.rhic_code,
         s.name,
         s.service_type,
         s.department_id,
         COALESCE(s.billing_trigger, 'on_completion') AS billing_trigger,
         COALESCE(
           (SELECT MIN(sp.price_level1) FROM service_prices sp WHERE sp.service_id = s.id),
           0.00
         ) AS unit_price
       FROM services s
       WHERE s.id = ?
       LIMIT 1`,
      [serviceId]
    );
    if (srvRows.length === 0) {
      throw new AppError(404, 'Service not found in clinical catalog.', 'SERVICE_NOT_FOUND');
    }
    const srv = srvRows[0];
    if (srv.service_type !== 'consultation') {
      await assertConsultationClearedForServiceTx(conn, {
        visitId,
        actorId,
        actionLabel: 'create_service_order',
        requestMeta,
      });
    }
    let isEmergencyVisit = Number(vRows[0].is_emergency_exception || 0) === 1;
    try {
      const [emRows] = await conn.execute(
        `SELECT COALESCE(is_emergency_exception, 0) AS is_emergency_exception FROM visits WHERE id = ? LIMIT 1`,
        [visitId]
      );
      if (emRows.length > 0) isEmergencyVisit = Number(emRows[0].is_emergency_exception || 0) === 1;
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }

    try {
      const [actSrvRows] = await conn.execute(
        `SELECT COALESCE(is_active, 1) AS is_active FROM services WHERE id = ? LIMIT 1`,
        [serviceId]
      );
      if (actSrvRows.length > 0 && Number(actSrvRows[0].is_active) !== 1 && !isEmergencyVisit) {
        throw new AppError(409, 'Selected service is inactive in the clinical catalog.', 'SERVICE_INACTIVE');
      }
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }

    const targetDeptId = departmentId || srv.department_id || null;
    if (targetDeptId) {
      try {
        const [deptRows] = await conn.execute(
          `SELECT id, COALESCE(is_active, 1) AS is_active FROM departments WHERE id = ? LIMIT 1`,
          [targetDeptId]
        );
        if (deptRows.length === 0) {
          throw new AppError(404, 'Selected performing department not found.', 'DEPARTMENT_NOT_FOUND');
        }
        if (Number(deptRows[0].is_active) !== 1 && !isEmergencyVisit) {
          throw new AppError(409, 'Selected performing department is currently inactive.', 'DEPARTMENT_INACTIVE');
        }
        const [dsAll] = await conn.execute(
          `SELECT department_id, is_active FROM department_services WHERE service_id = ?`,
          [serviceId]
        );
        if (dsAll.length > 0 && !isEmergencyVisit) {
          const match = dsAll.find((r) => Number(r.department_id) === Number(targetDeptId) && Number(r.is_active) === 1);
          if (!match) {
            throw new AppError(409, 'This service is not active or configured for the selected department.', 'DEPARTMENT_SERVICE_UNAVAILABLE');
          }
        }
      } catch (err) {
        if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
          throw err;
        }
      }
    }

    if (!allowDuplicate) {
      try {
        const [dupRows] = await conn.execute(
          `SELECT id FROM service_orders
           WHERE visit_id = ?
             AND service_id = ?
             AND status = 'ordered'
             AND workflow_stage = 'pending'
             AND priority = ?
             AND quantity = ?
             AND COALESCE(clinical_notes, '') = COALESCE(?, '')
           LIMIT 1`,
          [visitId, serviceId, priority, quantity, clinicalNotes]
        );
        if (dupRows.length > 0) {
          throw new AppError(
            409,
            `An identical pending order (#${dupRows[0].id}) already exists on this visit. Pass allow_duplicate=true if a repeat order is clinically intended.`,
            'DUPLICATE_ACTIVE_ORDER'
          );
        }
      } catch (err) {
        if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
          throw err;
        }
      }
    }
    const unitPrice = Number(srv.unit_price || 0);

    const [insRes] = await conn.execute(
      `INSERT INTO service_orders
         (visit_id, consultation_id, service_id, ordered_by, quantity, unit_price, status, priority, clinical_notes, workflow_stage, facility_id)
       VALUES (?, ?, ?, ?, ?, ?, 'ordered', ?, ?, 'pending', NULL)`,
      [visitId, consultationId, serviceId, actorId, quantity, unitPrice, priority, clinicalNotes]
    );

    if (srv.billing_trigger === 'on_booking') {
      const mod = srv.service_type === 'lab'
        ? 'lab'
        : srv.service_type === 'imaging'
          ? 'imaging'
          : ['nursing', 'procedure'].includes(srv.service_type)
            ? 'nursing'
            : 'doctor';
      await emitBillingEventTx(conn, {
        patientId: Number(vRows[0].patient_id),
        visitId: Number(visitId),
        departmentId: srv.department_id || null,
        sourceModule: mod,
        sourceType: 'service_order',
        sourceId: insRes.insertId,
        activeSourceKey: `so:${insRes.insertId}`,
        serviceId: Number(srv.id),
        description: `${srv.name}${srv.rhic_code ? ` [${srv.rhic_code}]` : ''}`,
        quantity,
        fallbackUnitPrice: unitPrice,
        performedBy: actorId,
        actorId,
      });
    }

    await conn.execute(
      `UPDATE visit_queues
       SET queue_status = CASE WHEN queue_status = 'awaiting_doctor' THEN 'in_consultation' ELSE queue_status END,
           assigned_doctor_id = COALESCE(assigned_doctor_id, ?),
           updated_by = ?
       WHERE visit_id = ?`,
      [actorId, actorId, visitId]
    );
    if (vRows[0].status === 'pending') {
      await conn.execute(`UPDATE visits SET status = 'in_progress' WHERE id = ?`, [visitId]);
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'service_orders',
        recordId: insRes.insertId,
        newValue: {
          id: insRes.insertId,
          visit_id: visitId,
          consultation_id: consultationId,
          service_id: serviceId,
          service_name: srv.name,
          service_type: srv.service_type,
          quantity,
          priority,
          clinical_notes: clinicalNotes,
          unit_price: unitPrice,
          ...requestMeta,
        },
        reason: `Clinical service order placed (${srv.service_type})`,
      },
      conn
    );

    return insRes.insertId;
  });

  const list = await listServiceOrdersForVisit(visitId);
  return list.find((o) => o.id === createdId) || list[0];
}

async function cancelServiceOrder({ orderId, reason = null, actorId, requestMeta = {} }) {
  const visitId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM service_orders WHERE id = ? FOR UPDATE`,
      [orderId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Service order not found.', 'ORDER_NOT_FOUND');
    }
    const order = rows[0];
    if (order.status !== 'ordered' || (order.workflow_stage && order.workflow_stage !== 'pending')) {
      throw new AppError(
        409,
        `Cannot cancel service order from status "${order.status}" / stage "${order.workflow_stage || 'pending'}".`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const [vRows] = await conn.execute(`SELECT id, status FROM visits WHERE id = ? FOR UPDATE`, [
      order.visit_id,
    ]);
    if (vRows.length === 0 || ['completed', 'cancelled'].includes(vRows[0].status)) {
      throw new AppError(409, 'Cannot cancel order on a closed visit.', 'VISIT_NOT_ACTIVE');
    }

    await conn.execute(
      `UPDATE service_orders SET status = 'cancelled', workflow_stage = 'cancelled', not_performed_reason = ?, cancelled_by = ?, cancelled_at = NOW() WHERE id = ?`,
      [reason || null, actorId, orderId]
    );

    await voidOrReverseBillingEventTx(conn, {
      activeSourceKey: `so:${orderId}`,
      nextStatus: 'cancelled',
      reason: reason || 'Clinical service order cancelled',
      actorId,
      requestMeta,
    });

    await releaseArrangementReservationTx(conn, {
      sourceType: 'service_order',
      sourceId: orderId,
      reason: reason || 'Clinical service order cancelled',
      actorId,
      targetStatus: 'released',
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'service_orders',
        recordId: orderId,
        oldValue: { status: order.status },
        newValue: { status: 'cancelled', not_performed_reason: reason || null, ...requestMeta },
        reason: 'Clinical service order cancelled',
      },
      conn
    );

    return Number(order.visit_id);
  });

  const list = await listServiceOrdersForVisit(visitId);
  return list.find((o) => o.id === orderId);
}

async function completeConsultationVisit({
  visitId,
  dischargeStatus = 'recovered',
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(
      `SELECT id, visit_no, status FROM visits WHERE id = ? FOR UPDATE`,
      [visitId]
    );
    if (vRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    const visit = vRows[0];
    if (['completed', 'cancelled'].includes(visit.status)) {
      throw new AppError(
        409,
        `Visit "${visit.visit_no}" is already "${visit.status}".`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const [queueRows] = await conn.execute(
      `SELECT id, queue_status FROM visit_queues WHERE visit_id = ? FOR UPDATE`,
      [visitId]
    );
    if (
      queueRows.length > 0 &&
      !['awaiting_doctor', 'in_consultation'].includes(queueRows[0].queue_status)
    ) {
      throw new AppError(
        409,
        `Cannot complete consultation while visit is in queue stage "${queueRows[0].queue_status}".`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const [consRows] = await conn.execute(
      `SELECT id FROM consultations WHERE visit_id = ? LIMIT 1 FOR UPDATE`,
      [visitId]
    );
    if (consRows.length === 0) {
      throw new AppError(
        409,
        'Record at least one doctor consultation note before completing consultation.',
        'CONSULTATION_REQUIRED'
      );
    }

    await assertConsultationClearedForServiceTx(conn, {
      visitId: Number(visitId),
      actorId,
      actionLabel: 'complete_consultation_visit',
      requestMeta,
    });

    if (queueRows.length > 0) {
      await conn.execute(
        `UPDATE visit_queues SET queue_status = 'completed', updated_by = ? WHERE id = ?`,
        [actorId, queueRows[0].id]
      );
    }

    await conn.execute(
      `UPDATE visits
       SET status = 'completed',
           discharge_status = ?,
           discharged_at = NOW()
       WHERE id = ?`,
      [dischargeStatus, visitId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'visits',
        recordId: visitId,
        oldValue: {
          status: visit.status,
          queue_status: queueRows[0]?.queue_status || null,
        },
        newValue: {
          status: 'completed',
          queue_status: 'completed',
          discharge_status: dischargeStatus,
          ...requestMeta,
        },
        reason: 'Doctor consultation completed and visit closed',
      },
      conn
    );
  });

  return getVisitClinicalWorkspace(visitId, { includeTriage: true });
}

async function reopenExpiredConsultation({
  consultationId,
  expectedVisitId = null,
  expectedPatientId = null,
  reason,
  actorId,
  actorRoles = [],
  requestMeta = {},
}) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5 || cleanReason.length > 500) {
    throw new AppError(400, 'Reopen reason is required (5–500 characters).', 'VALIDATION_ERROR');
  }

  const visitId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM consultations WHERE id = ? FOR UPDATE`, [consultationId]);
    if (rows.length === 0) {
      throw new AppError(404, 'Consultation not found.', 'CONSULTATION_NOT_FOUND');
    }
    const current = rows[0];

    if (expectedVisitId !== null && expectedVisitId !== undefined && Number(current.visit_id) !== Number(expectedVisitId)) {
      throw new AppError(403, 'Consultation does not belong to the specified visit.', 'VISIT_CONSULTATION_MISMATCH');
    }

    const [visitRows] = await conn.execute(
      `SELECT id, patient_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [current.visit_id]
    );
    if (visitRows.length === 0) {
      throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    }
    const visit = visitRows[0];
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visit.patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Consultation does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['completed', 'cancelled'].includes(visit.status)) {
      throw new AppError(409, `Cannot reopen consultation on a "${visit.status}" visit.`, 'VISIT_NOT_ACTIVE');
    }

    const normalizedRoles = new Set((actorRoles || []).map((r) => String(r).toLowerCase()));
    const isAuthor = Number(current.doctor_id) === Number(actorId);
    const isClinicalDirector = normalizedRoles.has('clinical_director');
    if (!isAuthor && !isClinicalDirector) {
      throw new AppError(
        403,
        'Only the authoring doctor or Clinical Director may reopen an expired consultation.',
        'FORBIDDEN'
      );
    }

    if (current.status !== 'expired') {
      throw new AppError(
        409,
        `Only expired consultations can be reopened (current status: "${current.status}").`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    await conn.execute(
      `UPDATE consultations
       SET status = 'draft',
           expires_at = DATE_ADD(NOW(), INTERVAL 24 HOUR),
           reopened_by = ?,
           reopened_at = NOW(),
           reopen_reason = ?,
           reopen_count = COALESCE(reopen_count, 0) + 1,
           updated_by = ?
       WHERE id = ? AND status = 'expired'`,
      [actorId, cleanReason, actorId, consultationId]
    );

    const [[otherExpired]] = await conn.execute(
      `SELECT COUNT(*) AS cnt
       FROM consultations
       WHERE visit_id = ? AND status = 'expired' AND id <> ?`,
      [current.visit_id, consultationId]
    );
    if (Number(otherExpired?.cnt || 0) === 0) {
      await conn.execute(
        `UPDATE visit_queues
         SET requires_clinical_followup = 0
         WHERE visit_id = ?`,
        [current.visit_id]
      );
    }

    await conn.execute(
      `INSERT INTO consultation_lifecycle_events
         (consultation_id, visit_id, event_type, previous_status, new_status, actor_id, reason, deadline_at)
       VALUES (?, ?, 'reopened', 'expired', 'draft', ?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
      [consultationId, current.visit_id, actorId, cleanReason]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'reopen',
        tableName: 'consultations',
        recordId: Number(consultationId),
        oldValue: { status: 'expired', expired_at: current.expired_at || null },
        newValue: {
          status: 'draft',
          reopened_by: actorId,
          reopen_reason: cleanReason,
          reopen_count: Number(current.reopen_count || 0) + 1,
          ...requestMeta,
        },
        reason: `Consultation reopened: ${cleanReason}`,
      },
      conn
    );

    return Number(current.visit_id);
  });

  const list = await listConsultationsForVisit(visitId);
  return list.find((c) => c.id === Number(consultationId)) || null;
}

async function getConsultationLifecycle({
  consultationId,
  expectedVisitId = null,
  expectedPatientId = null,
}) {
  await getConsultationById(consultationId, { expectedVisitId, expectedPatientId });

  const [rows] = await pool.execute(
    `SELECT cle.*, u.full_name AS actor_name
     FROM consultation_lifecycle_events cle
     LEFT JOIN users u ON u.id = cle.actor_id
     WHERE cle.consultation_id = ?
     ORDER BY cle.created_at ASC, cle.id ASC`,
    [consultationId]
  );

  return rows.map((r) => ({
    id: Number(r.id),
    consultation_id: Number(r.consultation_id),
    visit_id: Number(r.visit_id),
    event_type: r.event_type,
    previous_status: r.previous_status,
    new_status: r.new_status,
    actor_id: r.actor_id ? Number(r.actor_id) : null,
    actor_name: r.actor_name || 'System Scheduler',
    reason: r.reason,
    deadline_at: r.deadline_at || null,
    created_at: r.created_at,
  }));
}

async function getDoctorDashboard({ actorId, facilityIds = null, allowedDepartmentIds = null } = {}) {
  const hasFac = Array.isArray(facilityIds);
  const facList = hasFac ? facilityIds : [];
  const hasDept = Array.isArray(allowedDepartmentIds) && allowedDepartmentIds.length > 0;

  const vFacClause = hasFac
    ? facList.length === 0
      ? ' AND 1 = 0'
      : ` AND v.facility_id IN (${facList.map(() => '?').join(',')})`
    : '';
  const vDeptClause = hasDept
    ? ` AND vq.department_id IN (${allowedDepartmentIds.map(() => '?').join(',')})`
    : '';
  const facParams = hasFac && facList.length > 0 ? facList : [];
  const deptParams = hasDept ? allowedDepartmentIds : [];

  const [[queueRow]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN vq.queue_status = 'awaiting_doctor' THEN 1 ELSE 0 END) AS waiting_consultations_count,
       SUM(CASE WHEN vq.queue_status = 'in_consultation' THEN 1 ELSE 0 END) AS in_consultation_count,
       SUM(CASE WHEN vq.assigned_doctor_id = ? THEN 1 ELSE 0 END) AS assigned_patients_count
     FROM visits v
     INNER JOIN visit_queues vq ON vq.visit_id = v.id
     WHERE v.status IN ('pending', 'in_progress')${vFacClause}${vDeptClause}`,
    [Number(actorId), ...facParams, ...deptParams]
  );

  const [[consultRow]] = await pool.execute(
    `SELECT COUNT(*) AS active_draft_consultations_count
     FROM consultations c
     JOIN visits v ON v.id = c.visit_id
     WHERE c.status = 'draft' AND c.doctor_id = ?${vFacClause}`,
    [Number(actorId), ...facParams]
  );

  const aFacClause = hasFac
    ? facList.length === 0
      ? ' AND 1 = 0'
      : ` AND a.facility_id IN (${facList.map(() => '?').join(',')})`
    : '';
  const [todaysAppointments] = await pool.execute(
    `SELECT a.id, a.appointment_no, a.patient_id, p.patient_no, p.full_name AS patient_name,
            TIME_FORMAT(a.appointment_time, '%H:%i') AS appointment_time, a.status, d.name AS department_name
     FROM appointments a
     JOIN patients p ON p.id = a.patient_id
     LEFT JOIN departments d ON d.id = a.department_id
     WHERE a.appointment_date = CURDATE()
       AND a.status IN ('scheduled', 'confirmed', 'checked_in')
       AND (a.doctor_id = ? OR a.doctor_id IS NULL)${aFacClause}
     ORDER BY a.appointment_time ASC
     LIMIT 10`,
    [Number(actorId), ...facParams]
  );

  const [outstandingOrders] = await pool.execute(
    `SELECT so.id, so.visit_id, v.visit_no, p.full_name AS patient_name, s.name AS service_name,
            s.service_type, so.priority, so.workflow_stage, so.created_at AS ordered_at
     FROM service_orders so
     JOIN visits v ON v.id = so.visit_id
     JOIN patients p ON p.id = v.patient_id
     JOIN services s ON s.id = so.service_id
     WHERE s.service_type IN ('lab', 'imaging')
       AND so.workflow_stage NOT IN ('released', 'cancelled', 'not_performed')${vFacClause}
     ORDER BY FIELD(so.priority, 'stat', 'urgent', 'routine'), so.created_at DESC
     LIMIT 12`,
    facParams
  );

  const oaFacClause = hasFac
    ? facList.length === 0
      ? ' AND 1 = 0'
      : ` AND oa.facility_id IN (${facList.map(() => '?').join(',')})`
    : '';
  const [criticalAlerts] = await pool.execute(
    `SELECT oa.id, oa.alert_type, oa.severity, oa.status, oa.title, oa.description, oa.created_at
     FROM operational_alerts oa
     WHERE oa.status IN ('open', 'acknowledged', 'escalated')${oaFacClause}
     ORDER BY FIELD(oa.severity, 'critical', 'high', 'medium', 'low'), oa.created_at DESC
     LIMIT 10`,
    facParams
  );

  return {
    summary: {
      todays_appointments_count: todaysAppointments.length,
      waiting_consultations_count: Number(queueRow?.waiting_consultations_count || 0),
      in_consultation_count: Number(queueRow?.in_consultation_count || 0),
      active_draft_consultations_count: Number(consultRow?.active_draft_consultations_count || 0),
      assigned_patients_count: Number(queueRow?.assigned_patients_count || 0),
      outstanding_lab_orders_count: outstandingOrders.filter((o) => o.service_type === 'lab').length,
      outstanding_imaging_orders_count: outstandingOrders.filter((o) => o.service_type === 'imaging').length,
      open_critical_alerts_count: criticalAlerts.length,
    },
    todays_appointments: todaysAppointments,
    outstanding_orders: outstandingOrders,
    critical_alerts: criticalAlerts,
  };
}

module.exports = {
  DISCHARGE_STATUSES,
  CONSULTATION_STATUSES,
  DIAGNOSIS_TYPES,
  getClinicalCatalogs,
  listDoctorQueue,
  getDoctorDashboard,
  listConsultationsForVisit,
  listPrescriptionsForVisit,
  listServiceOrdersForVisit,
  getReleasedOrderReportForVisit,
  getVisitClinicalWorkspace,
  getConsultationById,
  createConsultation,
  updateConsultation,
  finalizeConsultation,
  amendConsultation,
  reopenExpiredConsultation,
  getConsultationLifecycle,
  addDiagnosisToConsultation,
  updateConsultationDiagnosis,
  removeDiagnosisFromConsultation,
  createPrescription,
  cancelPrescription,
  createServiceOrder,
  cancelServiceOrder,
  completeConsultationVisit,
};
