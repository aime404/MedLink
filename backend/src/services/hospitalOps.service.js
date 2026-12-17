const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

function genRef(prefix) {
  return `${prefix}-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function listWardsAndBeds() {
  const [wards] = await pool.execute(
    `SELECT w.id, w.ward_name, w.ward_type, w.department_id, d.name AS department_name, w.is_active
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     ORDER BY w.ward_name ASC`
  );
  const [beds] = await pool.execute(
    `SELECT b.id, b.ward_id, b.bed_number, b.status,
            a.id AS active_admission_id, a.patient_id, p.full_name AS patient_name, p.patient_no
     FROM beds b
     LEFT JOIN admissions a ON a.bed_id = b.id AND a.status = 'admitted'
     LEFT JOIN patients p ON p.id = a.patient_id
     ORDER BY b.ward_id ASC, b.bed_number ASC`
  );
  return { wards, beds };
}

async function listAdmissions({ status = null, visitId = null, patientId = null } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    clauses.push('a.status = ?');
    params.push(status);
  }
  if (visitId) {
    clauses.push('a.visit_id = ?');
    params.push(Number(visitId));
  }
  if (patientId) {
    clauses.push('a.patient_id = ?');
    params.push(Number(patientId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT a.*,
            p.full_name AS patient_name, p.patient_no,
            v.visit_no, v.payer_type,
            b.bed_number, w.id AS ward_id, w.ward_name, w.ward_type,
            doc.full_name AS admitting_doctor_name,
            ddoc.full_name AS discharge_doctor_name
     FROM admissions a
     JOIN patients p ON p.id = a.patient_id
     JOIN visits v ON v.id = a.visit_id
     LEFT JOIN beds b ON b.id = a.bed_id
     LEFT JOIN wards w ON w.id = b.ward_id
     LEFT JOIN users doc ON doc.id = a.admitting_doctor_id
     LEFT JOIN users ddoc ON ddoc.id = a.discharge_doctor_id
     ${where}
     ORDER BY a.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function getAdmissionDetail(admissionId) {
  const rows = await listAdmissions({});
  const admission = rows.find((r) => Number(r.id) === Number(admissionId));
  if (!admission) {
    throw new AppError(404, 'Admission record not found.', 'ADMISSION_NOT_FOUND');
  }
  const [notes] = await pool.execute(
    `SELECT an.*, u.full_name AS recorded_by_name
     FROM admission_notes an
     JOIN users u ON u.id = an.recorded_by
     WHERE an.admission_id = ?
     ORDER BY an.id DESC`,
    [admissionId]
  );
  const [transfers] = await pool.execute(
    `SELECT bt.*,
            fb.bed_number AS from_bed_number, fw.ward_name AS from_ward_name,
            tb.bed_number AS to_bed_number, tw.ward_name AS to_ward_name,
            u.full_name AS transferred_by_name
     FROM bed_transfers bt
     JOIN beds fb ON fb.id = bt.from_bed_id
     JOIN wards fw ON fw.id = fb.ward_id
     JOIN beds tb ON tb.id = bt.to_bed_id
     JOIN wards tw ON tw.id = tb.ward_id
     JOIN users u ON u.id = bt.transferred_by
     WHERE bt.admission_id = ?
     ORDER BY bt.id DESC`,
    [admissionId]
  );
  const [mar] = await pool.execute(
    `SELECT m.*, d.name AS drug_name, u.full_name AS administered_by_name
     FROM medication_administrations m
     JOIN drugs d ON d.id = m.drug_id
     JOIN users u ON u.id = m.administered_by
     WHERE m.visit_id = ?
     ORDER BY m.id DESC`,
    [admission.visit_id]
  );
  const [assessments] = await pool.execute(
    `SELECT na.*, u.full_name AS assessed_by_name
     FROM nursing_assessments na
     JOIN users u ON u.id = na.assessed_by
     WHERE na.visit_id = ?
     ORDER BY na.id DESC`,
    [admission.visit_id]
  );
  return { admission, notes, bed_transfers: transfers, mar, nursing_assessments: assessments };
}

async function createInpatientAdmission({
  visitId,
  bedId,
  dailyBedRate = 0,
  admissionReason,
  admissionDiagnosis = null,
  admissionNotes = null,
  actorId,
  req,
}) {
  if (!visitId || !bedId || !admissionReason) {
    throw new AppError(400, 'visit_id, bed_id, and admission_reason are required.', 'VALIDATION_ERROR');
  }
  const admId = await withTransaction(async (conn) => {
    const [bRows] = await conn.execute(`SELECT id, status FROM beds WHERE id = ? FOR UPDATE`, [bedId]);
    if (bRows.length === 0) throw new AppError(404, 'Bed not found.', 'BED_NOT_FOUND');
    if (bRows[0].status !== 'available') {
      throw new AppError(409, 'Selected bed is not available.', 'BED_UNAVAILABLE');
    }
    const [vRows] = await conn.execute(
      `SELECT id, patient_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [visitId]
    );
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    if (vRows[0].status === 'cancelled') {
      throw new AppError(409, 'Cannot admit a cancelled visit.', 'INVALID_VISIT_STATUS');
    }
    const [existing] = await conn.execute(
      `SELECT id FROM admissions WHERE visit_id = ? AND status = 'admitted' LIMIT 1 FOR UPDATE`,
      [visitId]
    );
    if (existing.length > 0) {
      throw new AppError(409, 'Patient already has an active admission for this visit.', 'ALREADY_ADMITTED');
    }
    const [ins] = await conn.execute(
      `INSERT INTO admissions
       (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, admission_reason, admission_diagnosis, admission_notes, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'admitted')`,
      [
        vRows[0].patient_id,
        visitId,
        actorId,
        bedId,
        Number(dailyBedRate || 0),
        String(admissionReason).trim(),
        admissionDiagnosis ? String(admissionDiagnosis).trim() : null,
        admissionNotes ? String(admissionNotes).trim() : null,
      ]
    );
    await conn.execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [bedId]);
    await conn.execute(`UPDATE visits SET status = 'in_progress' WHERE id = ? AND status = 'open'`, [visitId]);
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'admissions',
        recordId: ins.insertId,
        newValue: { visit_id: visitId, bed_id: bedId, admission_reason: admissionReason, admission_diagnosis: admissionDiagnosis },
        reason: 'Inpatient admission authorized',
      },
      conn
    );
    return ins.insertId;
  });
  return getAdmissionDetail(admId);
}

async function transferInpatientBed({ admissionId, toBedId, transferReason, actorId, req }) {
  if (!toBedId || !transferReason) {
    throw new AppError(400, 'to_bed_id and transfer_reason are required.', 'VALIDATION_ERROR');
  }
  await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (adm.status !== 'admitted') {
      throw new AppError(409, 'Only active admitted patients can transfer beds.', 'ADMISSION_NOT_ACTIVE');
    }
    if (Number(adm.bed_id) === Number(toBedId)) {
      throw new AppError(400, 'Destination bed must differ from current bed.', 'SAME_BED');
    }
    const [bRows] = await conn.execute(`SELECT id, status FROM beds WHERE id = ? FOR UPDATE`, [toBedId]);
    if (bRows.length === 0) throw new AppError(404, 'Destination bed not found.', 'BED_NOT_FOUND');
    if (bRows[0].status !== 'available') {
      throw new AppError(409, 'Destination bed is not available.', 'BED_UNAVAILABLE');
    }
    if (adm.bed_id) {
      await conn.execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [adm.bed_id]);
    }
    await conn.execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [toBedId]);
    await conn.execute(`UPDATE admissions SET bed_id = ? WHERE id = ?`, [toBedId, admissionId]);
    const [trf] = await conn.execute(
      `INSERT INTO bed_transfers (admission_id, patient_id, visit_id, from_bed_id, to_bed_id, transfer_reason, transferred_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [admissionId, adm.patient_id, adm.visit_id, adm.bed_id, toBedId, String(transferReason).trim(), actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bed_transfers',
        recordId: trf.insertId,
        newValue: { admission_id: admissionId, from_bed_id: adm.bed_id, to_bed_id: toBedId, transfer_reason: transferReason },
        reason: 'Inpatient bed transfer',
      },
      conn
    );
  });
  return getAdmissionDetail(admissionId);
}

async function addAdmissionNote({ admissionId, noteType = 'daily_round', clinicalNote, vitalsSnapshot = null, actorId, req }) {
  if (!clinicalNote || !String(clinicalNote).trim()) {
    throw new AppError(400, 'clinical_note is required.', 'VALIDATION_ERROR');
  }
  const allowed = ['daily_round', 'nursing_observation', 'progress', 'discharge_plan'];
  if (!allowed.includes(noteType)) {
    throw new AppError(400, `note_type must be one of: ${allowed.join(', ')}`, 'VALIDATION_ERROR');
  }
  const noteId = await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT id, patient_id, visit_id, status FROM admissions WHERE id = ?`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    const [ins] = await conn.execute(
      `INSERT INTO admission_notes (admission_id, patient_id, visit_id, note_type, clinical_note, vitals_snapshot, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [admissionId, adm.patient_id, adm.visit_id, noteType, String(clinicalNote).trim(), vitalsSnapshot ? JSON.stringify(vitalsSnapshot) : null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'admission_notes',
        recordId: ins.insertId,
        newValue: { admission_id: admissionId, note_type: noteType },
        reason: 'Inpatient clinical note recorded',
      },
      conn
    );
    return ins.insertId;
  });
  return { id: noteId };
}

async function dischargeInpatient({
  admissionId,
  dischargeDiagnosis,
  dischargeSummary,
  dischargeInstructions = null,
  actorId,
  req,
}) {
  if (!dischargeDiagnosis || !dischargeSummary) {
    throw new AppError(400, 'discharge_diagnosis and discharge_summary are required.', 'VALIDATION_ERROR');
  }
  await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (adm.status !== 'admitted') {
      throw new AppError(409, 'Admission is already discharged or transferred.', 'ADMISSION_NOT_ACTIVE');
    }
    // Check financial balance unless exception_approved or paid/insurance covered
    const [invAgg] = await conn.execute(
      `SELECT COALESCE(SUM(patient_amount), 0) AS pat_resp
       FROM invoices WHERE visit_id = ? AND status NOT IN ('cancelled','refunded','draft')`,
      [adm.visit_id]
    );
    const [payAgg] = await conn.execute(
      `SELECT COALESCE(SUM(p.amount), 0) AS paid_pat
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       WHERE i.visit_id = ? AND p.status = 'recorded' AND p.payment_type IN ('patient','sponsor')`,
      [adm.visit_id]
    );
    const balance = Math.max(0, Number(invAgg[0].pat_resp || 0) - Number(payAgg[0].paid_pat || 0));
    if (balance > 0 && adm.discharge_financial_status !== 'exception_approved') {
      throw new AppError(
        402,
        `Outstanding patient balance (${balance.toFixed(2)} RWF) must be settled or cleared via approved financial exception before discharge.`,
        'DISCHARGE_FINANCIAL_CLEARANCE_REQUIRED'
      );
    }
    const finStatus = balance <= 0 ? 'cleared' : adm.discharge_financial_status;
    await conn.execute(
      `UPDATE admissions
       SET status = 'discharged',
           discharged_at = NOW(),
           discharge_doctor_id = ?,
           discharge_diagnosis = ?,
           discharge_summary = ?,
           discharge_instructions = ?,
           discharge_financial_status = ?
       WHERE id = ?`,
      [
        actorId,
        String(dischargeDiagnosis).trim(),
        String(dischargeSummary).trim(),
        dischargeInstructions ? String(dischargeInstructions).trim() : null,
        finStatus,
        admissionId,
      ]
    );
    if (adm.bed_id) {
      await conn.execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [adm.bed_id]);
    }
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'admissions',
        recordId: admissionId,
        newValue: { discharge_diagnosis: dischargeDiagnosis, discharge_financial_status: finStatus },
        reason: 'Inpatient discharged',
      },
      conn
    );
  });
  return getAdmissionDetail(admissionId);
}

async function listMarForVisit(visitId) {
  const [rows] = await pool.execute(
    `SELECT m.*, d.name AS drug_name, u.full_name AS administered_by_name
     FROM medication_administrations m
     JOIN drugs d ON d.id = m.drug_id
     JOIN users u ON u.id = m.administered_by
     WHERE m.visit_id = ?
     ORDER BY m.id DESC`,
    [visitId]
  );
  return rows;
}

async function recordMar({
  visitId,
  admissionId = null,
  prescriptionId = null,
  drugId,
  doseGiven,
  route = 'oral',
  administrationStatus = 'administered',
  notes = null,
  actorId,
  req,
}) {
  if (!visitId || !drugId || !doseGiven) {
    throw new AppError(400, 'visit_id, drug_id, and dose_given are required.', 'VALIDATION_ERROR');
  }
  const id = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id, patient_id FROM visits WHERE id = ?`, [visitId]);
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO medication_administrations
       (patient_id, visit_id, admission_id, prescription_id, drug_id, dose_given, route, administration_status, notes, administered_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vRows[0].patient_id, visitId, admissionId || null, prescriptionId || null, drugId, doseGiven, route, administrationStatus, notes || null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'medication_administrations',
        recordId: ins.insertId,
        newValue: { visit_id: visitId, drug_id: drugId, dose_given: doseGiven, administration_status: administrationStatus },
        reason: 'Medication administration recorded',
      },
      conn
    );
    return ins.insertId;
  });
  const rows = await listMarForVisit(visitId);
  return rows.find((r) => Number(r.id) === Number(id));
}

async function listNursingAssessmentsForVisit(visitId) {
  const [rows] = await pool.execute(
    `SELECT na.*, u.full_name AS assessed_by_name
     FROM nursing_assessments na
     JOIN users u ON u.id = na.assessed_by
     WHERE na.visit_id = ?
     ORDER BY na.id DESC`,
    [visitId]
  );
  return rows;
}

async function recordNursingAssessment({
  visitId,
  admissionId = null,
  assessmentType = 'general',
  findings,
  woundSite = null,
  careProvided = null,
  escalationRequired = false,
  actorId,
  req,
}) {
  if (!visitId || !findings) {
    throw new AppError(400, 'visit_id and findings are required.', 'VALIDATION_ERROR');
  }
  const id = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id, patient_id FROM visits WHERE id = ?`, [visitId]);
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO nursing_assessments
       (patient_id, visit_id, admission_id, assessment_type, findings, wound_site, care_provided, escalation_required, assessed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vRows[0].patient_id, visitId, admissionId || null, assessmentType, String(findings).trim(), woundSite || null, careProvided || null, escalationRequired ? 1 : 0, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'nursing_assessments',
        recordId: ins.insertId,
        newValue: { visit_id: visitId, assessment_type: assessmentType, escalation_required: Boolean(escalationRequired) },
        reason: 'Nursing assessment recorded',
      },
      conn
    );
    return ins.insertId;
  });
  const rows = await listNursingAssessmentsForVisit(visitId);
  return rows.find((r) => Number(r.id) === Number(id));
}

async function listReferrals({ patientId = null, visitId = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (patientId) {
    clauses.push('COALESCE(t.patient_id, v.patient_id) = ?');
    params.push(Number(patientId));
  }
  if (visitId) {
    clauses.push('t.visit_id = ?');
    params.push(Number(visitId));
  }
  if (scope) {
    clauses.push('t.referral_scope = ?');
    params.push(scope);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT t.*, v.visit_no,
            p.full_name AS patient_name, p.patient_no,
            fd.name AS from_department_name, td.name AS to_department_name,
            u.full_name AS referred_by_name
     FROM transfers t
     JOIN visits v ON v.id = t.visit_id
     JOIN patients p ON p.id = COALESCE(t.patient_id, v.patient_id)
     LEFT JOIN departments fd ON fd.id = t.from_department_id
     LEFT JOIN departments td ON td.id = t.to_department_id
     LEFT JOIN users u ON u.id = t.referred_by
     ${where}
     ORDER BY t.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function createReferral({
  visitId,
  referralScope = 'internal',
  fromDepartmentId = null,
  toDepartmentId = null,
  receivingFacility = null,
  receivingService = null,
  contactPerson = null,
  contactPhone = null,
  urgency = 'routine',
  reason,
  clinicalSummary = null,
  treatmentReceived = null,
  actorId,
  req,
}) {
  if (!visitId || !reason) {
    throw new AppError(400, 'visit_id and reason are required.', 'VALIDATION_ERROR');
  }
  if (referralScope === 'internal' && !toDepartmentId) {
    throw new AppError(400, 'to_department_id is required for internal referrals.', 'VALIDATION_ERROR');
  }
  if (referralScope === 'external' && !receivingFacility) {
    throw new AppError(400, 'receiving_facility is required for external referrals.', 'VALIDATION_ERROR');
  }
  const id = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id, patient_id FROM visits WHERE id = ?`, [visitId]);
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO transfers
       (visit_id, patient_id, referral_scope, from_department_id, to_department_id, receiving_facility, receiving_service,
        contact_person, contact_phone, transfer_type, urgency, reason, clinical_summary, treatment_received, decided_at, referred_by, transfer_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, 'requested')`,
      [
        visitId,
        vRows[0].patient_id,
        referralScope,
        fromDepartmentId || null,
        toDepartmentId || null,
        receivingFacility || null,
        receivingService || null,
        contactPerson || null,
        contactPhone || null,
        urgency === 'emergency' ? 'emergency' : 'not_emergency',
        urgency,
        String(reason).trim(),
        clinicalSummary || null,
        treatmentReceived || null,
        actorId,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'transfers',
        recordId: ins.insertId,
        newValue: { visit_id: visitId, referral_scope: referralScope, urgency },
        reason: 'Patient referral created',
      },
      conn
    );
    return ins.insertId;
  });
  const rows = await listReferrals({ visitId });
  return rows.find((r) => Number(r.id) === Number(id));
}

async function updateReferralStatus({ referralId, status, actorId, req }) {
  const allowed = ['approved', 'in_transit', 'received', 'cancelled'];
  if (!allowed.includes(status)) {
    throw new AppError(400, `status must be one of: ${allowed.join(', ')}`, 'VALIDATION_ERROR');
  }
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM transfers WHERE id = ? FOR UPDATE`, [referralId]);
    if (rows.length === 0) throw new AppError(404, 'Referral not found.', 'REFERRAL_NOT_FOUND');
    await conn.execute(
      `UPDATE transfers
       SET transfer_status = ?,
           approved_by = CASE WHEN ? = 'approved' THEN ? ELSE approved_by END,
           received_by = CASE WHEN ? = 'received' THEN ? ELSE received_by END,
           received_at = CASE WHEN ? = 'received' THEN NOW() ELSE received_at END
       WHERE id = ?`,
      [status, status, actorId, status, actorId, status, referralId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'transfers',
        recordId: referralId,
        newValue: { transfer_status: status },
        reason: 'Referral status updated',
      },
      conn
    );
  });
  const rows = await listReferrals({});
  return rows.find((r) => Number(r.id) === Number(referralId));
}

async function listConsents({ patientId = null, visitId = null } = {}) {
  const clauses = [];
  const params = [];
  if (patientId) {
    clauses.push('c.patient_id = ?');
    params.push(Number(patientId));
  }
  if (visitId) {
    clauses.push('c.visit_id = ?');
    params.push(Number(visitId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT c.*, p.full_name AS patient_name, p.patient_no, u.full_name AS recorded_by_name
     FROM patient_consents c
     JOIN patients p ON p.id = c.patient_id
     JOIN users u ON u.id = c.recorded_by
     ${where}
     ORDER BY c.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function recordConsent({
  patientId,
  visitId = null,
  serviceOrderId = null,
  procedureName,
  consentStatus,
  explanationSummary = null,
  refusalReason = null,
  patientOrGuardianName,
  signatureMethod = 'digital',
  witnessName = null,
  actorId,
  req,
}) {
  if (!patientId || !procedureName || !consentStatus || !patientOrGuardianName) {
    throw new AppError(400, 'patient_id, procedure_name, consent_status, and patient_or_guardian_name are required.', 'VALIDATION_ERROR');
  }
  if (consentStatus === 'refused' && (!refusalReason || !String(refusalReason).trim())) {
    throw new AppError(400, 'refusal_reason is required when documenting a patient refusal.', 'REFUSAL_REASON_REQUIRED');
  }
  const id = await withTransaction(async (conn) => {
    const consentNo = genRef('CNS');
    const [ins] = await conn.execute(
      `INSERT INTO patient_consents
       (consent_no, patient_id, visit_id, service_order_id, procedure_name, consent_status, explanation_summary, refusal_reason,
        patient_or_guardian_name, signature_method, witness_name, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        consentNo,
        patientId,
        visitId || null,
        serviceOrderId || null,
        String(procedureName).trim(),
        consentStatus,
        explanationSummary || null,
        refusalReason || null,
        String(patientOrGuardianName).trim(),
        signatureMethod,
        witnessName || null,
        actorId,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'patient_consents',
        recordId: ins.insertId,
        newValue: { consent_no: consentNo, patient_id: patientId, procedure_name: procedureName, consent_status: consentStatus },
        reason: consentStatus === 'refused' ? 'Procedure refusal documented' : 'Patient consent recorded',
      },
      conn
    );
    return ins.insertId;
  });
  const rows = await listConsents({ patientId });
  return rows.find((r) => Number(r.id) === Number(id));
}

async function listIncidents({ status = null, patientId = null } = {}) {
  const clauses = [];
  const params = [];
  if (status) {
    clauses.push('ci.investigation_status = ?');
    params.push(status);
  }
  if (patientId) {
    clauses.push('ci.patient_id = ?');
    params.push(Number(patientId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT ci.*,
            p.full_name AS patient_name, p.patient_no,
            d.name AS department_name,
            rep.full_name AS reported_by_name,
            inv.full_name AS investigator_name
     FROM clinical_incidents ci
     LEFT JOIN patients p ON p.id = ci.patient_id
     LEFT JOIN departments d ON d.id = ci.department_id
     JOIN users rep ON rep.id = ci.reported_by
     LEFT JOIN users inv ON inv.id = ci.investigator_id
     ${where}
     ORDER BY ci.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function reportIncident({
  patientId = null,
  visitId = null,
  departmentId = null,
  incidentType,
  severity = 'moderate',
  description,
  immediateAction = null,
  actorId,
  req,
}) {
  if (!incidentType || !description) {
    throw new AppError(400, 'incident_type and description are required.', 'VALIDATION_ERROR');
  }
  const id = await withTransaction(async (conn) => {
    const incidentNo = genRef('INC');
    const [ins] = await conn.execute(
      `INSERT INTO clinical_incidents
       (incident_no, patient_id, visit_id, department_id, incident_type, severity, description, immediate_action, reported_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        incidentNo,
        patientId || null,
        visitId || null,
        departmentId || null,
        String(incidentType).trim(),
        severity,
        String(description).trim(),
        immediateAction || null,
        actorId,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'clinical_incidents',
        recordId: ins.insertId,
        newValue: { incident_no: incidentNo, incident_type: incidentType, severity },
        reason: 'Clinical incident reported',
      },
      conn
    );
    return ins.insertId;
  });
  const rows = await listIncidents({});
  return rows.find((r) => Number(r.id) === Number(id));
}

async function investigateIncident({
  incidentId,
  investigationStatus = 'under_investigation',
  investigationFindings,
  correctiveAction = null,
  actorId,
  req,
}) {
  const allowed = ['under_investigation', 'resolved', 'closed'];
  if (!allowed.includes(investigationStatus) || !investigationFindings) {
    throw new AppError(400, 'Valid investigation_status and investigation_findings are required.', 'VALIDATION_ERROR');
  }
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT id FROM clinical_incidents WHERE id = ? FOR UPDATE`, [incidentId]);
    if (rows.length === 0) throw new AppError(404, 'Incident not found.', 'INCIDENT_NOT_FOUND');
    await conn.execute(
      `UPDATE clinical_incidents
       SET investigation_status = ?,
           investigator_id = ?,
           investigation_findings = ?,
           corrective_action = ?,
           resolved_at = CASE WHEN ? IN ('resolved','closed') THEN NOW() ELSE resolved_at END
       WHERE id = ?`,
      [
        investigationStatus,
        actorId,
        String(investigationFindings).trim(),
        correctiveAction || null,
        investigationStatus,
        incidentId,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'clinical_incidents',
        recordId: incidentId,
        newValue: { investigation_status: investigationStatus },
        reason: 'Clinical incident investigated',
      },
      conn
    );
  });
  const rows = await listIncidents({});
  return rows.find((r) => Number(r.id) === Number(incidentId));
}

async function listCertificates({ patientId = null, visitId = null } = {}) {
  const clauses = [];
  const params = [];
  if (patientId) {
    clauses.push('c.patient_id = ?');
    params.push(Number(patientId));
  }
  if (visitId) {
    clauses.push('c.visit_id = ?');
    params.push(Number(visitId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT c.*, p.full_name AS patient_name, p.patient_no, u.full_name AS doctor_name
     FROM certificates c
     JOIN patients p ON p.id = c.patient_id
     JOIN users u ON u.id = c.doctor_id
     ${where}
     ORDER BY c.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function issueCertificate({ patientId, visitId = null, certType, prefixNote = null, content, actorId, req }) {
  const allowed = ['MEDICAL_LEAVE', 'SICK_CHILD', 'DIETARY', 'MEDICAL_FITNESS'];
  if (!patientId || !allowed.includes(certType) || !content) {
    throw new AppError(400, 'patient_id, valid cert_type, and content are required.', 'VALIDATION_ERROR');
  }
  const serializedContent = typeof content === 'string'
    ? (() => { try { JSON.parse(content); return content; } catch { return JSON.stringify({ summary: content.trim() }); } })()
    : JSON.stringify(content);
  const id = await withTransaction(async (conn) => {
    const docRef = genRef('CRT');
    const qrToken = crypto.randomBytes(16).toString('hex');
    const [ins] = await conn.execute(
      `INSERT INTO certificates (doc_ref, cert_type, prefix_note, patient_id, visit_id, doctor_id, content, qr_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [docRef, certType, prefixNote || null, patientId, visitId || null, actorId, serializedContent, qrToken]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'certificates',
        recordId: ins.insertId,
        newValue: { doc_ref: docRef, cert_type: certType, patient_id: patientId },
        reason: 'Medical certificate issued',
      },
      conn
    );
    return ins.insertId;
  });
  const rows = await listCertificates({ patientId });
  return rows.find((r) => Number(r.id) === Number(id));
}

async function getOperationalReportsSummary() {
  const [[patStats]] = await pool.execute(
    `SELECT COUNT(*) AS total_patients,
            SUM(CASE WHEN DATE(created_at) = CURDATE() THEN 1 ELSE 0 END) AS registrations_today
     FROM patients`
  );
  const [[apptStats]] = await pool.execute(
    `SELECT SUM(CASE WHEN DATE(appointment_date) = CURDATE() AND status <> 'cancelled' THEN 1 ELSE 0 END) AS appointments_today
     FROM appointments`
  );
  const [[queueStats]] = await pool.execute(
    `SELECT COUNT(*) AS waiting_queue_count
     FROM visit_queues
     WHERE queue_status IN ('waiting_triage','waiting_doctor','in_triage','in_consultation')`
  );
  const [[conStats]] = await pool.execute(
    `SELECT COUNT(*) AS total_consultations,
            SUM(CASE WHEN status = 'finalized' AND DATE(updated_at) = CURDATE() THEN 1 ELSE 0 END) AS consultations_completed_today
     FROM consultations`
  );
  const [[diagStats]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN s.service_type = 'lab' AND so.status IN ('ordered','in_progress') THEN 1 ELSE 0 END) AS lab_pending_orders,
       SUM(CASE WHEN s.service_type = 'lab' AND so.workflow_stage = 'released' AND DATE(so.result_at) = CURDATE() THEN 1 ELSE 0 END) AS lab_released_today,
       SUM(CASE WHEN s.service_type = 'imaging' AND so.status IN ('ordered','in_progress') THEN 1 ELSE 0 END) AS imaging_pending_orders,
       SUM(CASE WHEN s.service_type = 'imaging' AND so.workflow_stage = 'released' AND DATE(so.result_at) = CURDATE() THEN 1 ELSE 0 END) AS imaging_released_today
     FROM service_orders so
     JOIN services s ON s.id = so.service_id`
  );
  const [[pharmStats]] = await pool.execute(
    `SELECT
       (SELECT COUNT(*) FROM prescription_dispensations WHERE status = 'recorded' AND DATE(dispensed_at) = CURDATE()) AS dispensations_today,
       (SELECT COUNT(*) FROM drugs WHERE stock_qty <= COALESCE(reorder_level, 10)) AS low_stock_drugs`
  );
  const [[admStats]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN status = 'admitted' THEN 1 ELSE 0 END) AS active_admissions,
       SUM(CASE WHEN status = 'discharged' AND DATE(discharged_at) = CURDATE() THEN 1 ELSE 0 END) AS discharges_today
     FROM admissions`
  );
  const [[bedStats]] = await pool.execute(
    `SELECT COUNT(*) AS beds_total,
            SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS beds_occupied,
            SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) AS beds_available
     FROM beds`
  );
  const [[opsStats]] = await pool.execute(
    `SELECT
       (SELECT COUNT(*) FROM transfers WHERE transfer_status IN ('requested','approved','in_transit')) AS referrals_open,
       (SELECT COUNT(*) FROM clinical_incidents WHERE investigation_status IN ('reported','under_investigation')) AS incidents_open`
  );
  const [[finStats]] = await pool.execute(
    `SELECT
       COALESCE((SELECT SUM(GREATEST(0, patient_amount - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.status = 'recorded' AND p.payment_type IN ('patient','sponsor')), 0))) FROM invoices i WHERE i.status NOT IN ('cancelled','refunded','draft')), 0) AS outstanding_patient_ar,
       COALESCE((SELECT SUM(GREATEST(0, insurance_amount - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.status = 'recorded' AND p.payment_type = 'insurance'), 0))) FROM invoices i WHERE i.status NOT IN ('cancelled','refunded','draft')), 0) AS outstanding_insurance_ar,
       COALESCE((SELECT COUNT(*) FROM cashier_shifts WHERE status = 'open'), 0) AS cashier_shifts_open,
       COALESCE((SELECT SUM(amount) FROM payments WHERE status = 'recorded' AND DATE(paid_at) = CURDATE()), 0) AS cashier_collected_today`
  );
  const [deptRevenue] = await pool.execute(
    `SELECT COALESCE(d.name, 'General') AS department_name,
            COALESCE(SUM(be.gross_amount), 0) AS billed_amount
     FROM billing_events be
     LEFT JOIN departments d ON d.id = be.department_id
     WHERE be.status <> 'cancelled'
     GROUP BY COALESCE(d.name, 'General')
     ORDER BY billed_amount DESC
     LIMIT 15`
  );

  return {
    patients: { total_patients: Number(patStats.total_patients || 0), registrations_today: Number(patStats.registrations_today || 0) },
    queues: { appointments_today: Number(apptStats.appointments_today || 0), waiting_queue_count: Number(queueStats.waiting_queue_count || 0) },
    consultations: { total_consultations: Number(conStats.total_consultations || 0), completed_today: Number(conStats.consultations_completed_today || 0) },
    diagnostics: {
      lab_pending_orders: Number(diagStats.lab_pending_orders || 0),
      lab_released_today: Number(diagStats.lab_released_today || 0),
      imaging_pending_orders: Number(diagStats.imaging_pending_orders || 0),
      imaging_released_today: Number(diagStats.imaging_released_today || 0),
    },
    pharmacy: { dispensations_today: Number(pharmStats.dispensations_today || 0), low_stock_drugs: Number(pharmStats.low_stock_drugs || 0) },
    inpatient: {
      active_admissions: Number(admStats.active_admissions || 0),
      discharges_today: Number(admStats.discharges_today || 0),
      beds_total: Number(bedStats.beds_total || 0),
      beds_occupied: Number(bedStats.beds_occupied || 0),
      beds_available: Number(bedStats.beds_available || 0),
    },
    quality: { referrals_open: Number(opsStats.referrals_open || 0), incidents_open: Number(opsStats.incidents_open || 0) },
    finance: {
      outstanding_patient_ar: Number(finStats.outstanding_patient_ar || 0),
      outstanding_insurance_ar: Number(finStats.outstanding_insurance_ar || 0),
      cashier_shifts_open: Number(finStats.cashier_shifts_open || 0),
      cashier_collected_today: Number(finStats.cashier_collected_today || 0),
      department_revenue: deptRevenue.map((r) => ({ department_name: r.department_name, billed_amount: Number(r.billed_amount || 0) })),
    },
  };
}

module.exports = {
  listWardsAndBeds,
  listAdmissions,
  getAdmissionDetail,
  createInpatientAdmission,
  transferInpatientBed,
  addAdmissionNote,
  dischargeInpatient,
  listMarForVisit,
  recordMar,
  listNursingAssessmentsForVisit,
  recordNursingAssessment,
  listReferrals,
  createReferral,
  updateReferralStatus,
  listConsents,
  recordConsent,
  listIncidents,
  reportIncident,
  investigateIncident,
  listCertificates,
  issueCertificate,
  getOperationalReportsSummary,
};
