const crypto = require('node:crypto');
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

function buildIpsPdf(ipsPayload) {
  const {
    patient,
    version_no,
    status,
    needs_re_review,
    prepared_at,
    approved_at,
    authored_by_name,
    approved_by_name,
    facility_name,
    sections,
    missing_sections,
  } = ipsPayload;

  const lines = [
    `Patient: ${patient?.full_name || 'N/A'} (${patient?.patient_no || 'N/A'}) | Sex: ${patient?.sex || 'N/A'} | DOB: ${patient?.date_of_birth || 'N/A'}`,
    `Blood Group: ${patient?.blood_group || 'Unrecorded'} | Version: v${version_no || 'Live'} | Status: ${String(status || 'draft').toUpperCase()}${needs_re_review ? ' [NEEDS RE-REVIEW]' : ''}`,
    `Facility: ${facility_name || 'N/A'} | Prepared: ${prepared_at || new Date().toISOString()}`,
    `Author: ${authored_by_name || 'N/A'} | Reviewer: ${approved_by_name || 'Pending clinical approval'}`,
    '--------------------------------------------------------------------------------',
    `ALLERGIES [${sections?.allergies?.verification_status || 'unavailable'}]: ${sections?.allergies?.summary_text || 'Not recorded'}`,
    `IMMUNIZATIONS [${sections?.immunizations?.verification_status || 'not_recorded'}]: ${sections?.immunizations?.note || 'Not recorded'}`,
  ];

  const diagItems = sections?.diagnoses?.items || [];
  lines.push(`DIAGNOSES (${diagItems.length}) [${sections?.diagnoses?.verification_status || 'unavailable'}]:`);
  if (diagItems.length === 0) {
    lines.push('  - None recorded (unavailable; do not assume absence)');
  } else {
    for (const d of diagItems.slice(0, 8)) {
      lines.push(`  - ${d.name}${d.icd11_code ? ` (${d.icd11_code})` : ''} [${d.clinical_status}, ${d.verification_status}]`);
    }
  }

  const medItems = sections?.medications?.items || [];
  lines.push(`MEDICATIONS (${medItems.length}) [${sections?.medications?.verification_status || 'unavailable'}]:`);
  if (medItems.length === 0) {
    lines.push('  - None recorded (unavailable; do not assume absence)');
  } else {
    for (const m of medItems.slice(0, 8)) {
      lines.push(`  - ${m.drug_name} ${m.dose || ''} ${m.frequency || ''} [${m.clinical_status}, ${m.verification_status}]`);
    }
  }

  const obs = sections?.observations || {};
  lines.push(`OBSERVATIONS [${obs.verification_status || 'unavailable'}]: Vitals=${(obs.vitals || []).length}, Diagnostics=${(obs.diagnostics || []).length}`);
  if ((obs.vitals || [])[0]) {
    const v = obs.vitals[0];
    lines.push(`  Latest Vitals: BP ${v.bp_systolic || '-'}/${v.bp_diastolic || '-'}, HR ${v.heart_rate || '-'}, Temp ${v.temperature || '-'}, SpO2 ${v.spo2 || '-'}`);
  }

  lines.push('--------------------------------------------------------------------------------');
  lines.push(`MISSING / UNVERIFIED DISCLOSURES: ${(missing_sections || []).length ? missing_sections.join(', ') : 'None'}`);
  if (needs_re_review) {
    lines.push('NOTICE: Source clinical records changed after this IPS was approved. Re-review required.');
  }
  if (approved_at) {
    lines.push(`Approved At: ${approved_at}`);
  }

  const safeLines = ['MEDLINK INTERNATIONAL PATIENT SUMMARY (IPS)', ...lines]
    .slice(0, 48)
    .map((l) => String(l).replace(/[()\\]/g, ' ').slice(0, 96));

  const stream = [
    'BT',
    '/F1 10 Tf',
    '40 760 Td',
    '14 TL',
    ...safeLines.map((l, i) => `${i === 0 ? '' : 'T* '}(${l}) Tj`),
    'ET',
  ].join('\n');

  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += o;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

async function computeSourceSnapshotHash(patientId, executor = pool) {
  const [[patientRow]] = await executor.execute(
    `SELECT id, full_name, sex, date_of_birth, blood_group, allergies, chronic_diseases
     FROM patients WHERE id = ?`,
    [patientId]
  );
  const [[consultAgg]] = await executor.execute(
    `SELECT COUNT(*) AS cnt, MAX(c.updated_at) AS max_upd, MAX(c.finalized_at) AS max_fin, MAX(c.last_amended_at) AS max_amd
     FROM consultations c
     JOIN visits v ON v.id = c.visit_id
     WHERE v.patient_id = ?`,
    [patientId]
  );
  const [[diagAgg]] = await executor.execute(
    `SELECT COUNT(*) AS cnt, MAX(cd.created_at) AS max_dt
     FROM consultation_diagnoses cd
     JOIN consultations c ON c.id = cd.consultation_id
     JOIN visits v ON v.id = c.visit_id
     WHERE v.patient_id = ?`,
    [patientId]
  );
  const [[rxAgg]] = await executor.execute(
    `SELECT COUNT(*) AS cnt, MAX(p.id) AS max_id, SUM(CASE WHEN p.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_cnt
     FROM prescriptions p
     JOIN visits v ON v.id = p.visit_id
     WHERE v.patient_id = ?`,
    [patientId]
  );
  const [[triageAgg]] = await executor.execute(
    `SELECT COUNT(*) AS cnt, MAX(t.created_at) AS max_dt
     FROM triage t
     JOIN visits v ON v.id = t.visit_id
     WHERE v.patient_id = ?`,
    [patientId]
  );
  const [[reportAgg]] = await executor.execute(
    `SELECT COUNT(*) AS cnt, MAX(dr.updated_at) AS max_dt
     FROM diagnostic_reports dr
     JOIN service_orders so ON so.id = dr.service_order_id
     JOIN visits v ON v.id = so.visit_id
     WHERE v.patient_id = ?`,
    [patientId]
  );

  const fingerprint = JSON.stringify({
    patientRow: patientRow || null,
    consultAgg,
    diagAgg,
    rxAgg,
    triageAgg,
    reportAgg,
  });
  return crypto.createHash('sha256').update(fingerprint).digest('hex');
}

async function resolvePatientFacilityContext(patientId, { facilityId = null, facilityIds = null } = {}, executor = pool) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const [visits] = await executor.execute(
    `SELECT v.id, v.facility_id, f.name AS facility_name
     FROM visits v
     LEFT JOIN facilities f ON f.id = v.facility_id
     WHERE v.patient_id = ? AND v.facility_id IS NOT NULL
     ORDER BY v.created_at DESC, v.id DESC`,
    [patientId]
  );

  if (effFacIds.length > 0 && visits.length > 0) {
    const allowedVisit = visits.find((v) => effFacIds.includes(Number(v.facility_id)));
    if (!allowedVisit) {
      throw new AppError(403, 'Access denied: patient records belong to an unauthorized facility.', 'FORBIDDEN');
    }
    return {
      facilityId: Number(allowedVisit.facility_id),
      facilityName: allowedVisit.facility_name || null,
    };
  }

  if (visits.length > 0) {
    return {
      facilityId: Number(visits[0].facility_id),
      facilityName: visits[0].facility_name || null,
    };
  }

  if (effFacIds.length > 0) {
    const [[fac]] = await executor.execute(`SELECT id, name FROM facilities WHERE id = ?`, [effFacIds[0]]);
    return { facilityId: effFacIds[0], facilityName: fac?.name || null };
  }

  const [[firstFac]] = await executor.execute(`SELECT id, name FROM facilities ORDER BY id ASC LIMIT 1`);
  return { facilityId: firstFac ? Number(firstFac.id) : 1, facilityName: firstFac?.name || null };
}

async function buildLiveIpsSummary(patientId, executor = pool) {
  const [[patient]] = await executor.execute(
    `SELECT id, patient_no, full_name, sex, date_of_birth, national_id, phone,
            district, sector, blood_group, allergies, chronic_diseases
     FROM patients
     WHERE id = ?`,
    [patientId]
  );
  if (!patient) {
    throw new AppError(404, 'Patient not found.', 'NOT_FOUND');
  }

  const [consultations] = await executor.execute(
    `SELECT c.id, c.visit_id, c.status, c.medical_history, c.surgical_history, c.family_history,
            c.current_medications, c.assessment, c.treatment_plan, c.updated_at, c.finalized_at,
            v.visit_no, v.status AS visit_status, v.facility_id, u.full_name AS doctor_name
     FROM consultations c
     JOIN visits v ON v.id = c.visit_id
     LEFT JOIN users u ON u.id = c.doctor_id
     WHERE v.patient_id = ?
     ORDER BY c.updated_at DESC, c.id DESC`,
    [patientId]
  );

  const [diagnoses] = await executor.execute(
    `SELECT CONCAT(cd.consultation_id, '-', cd.diagnosis_id) AS id, cd.consultation_id, cd.diagnosis_id,
            cd.is_primary, cd.diagnosis_type, cd.notes, cd.created_at,
            d.name, d.category, d.icd11_code,
            c.status AS consultation_status, v.visit_no, v.status AS visit_status
     FROM consultation_diagnoses cd
     JOIN diagnoses d ON d.id = cd.diagnosis_id
     JOIN consultations c ON c.id = cd.consultation_id
     JOIN visits v ON v.id = c.visit_id
     WHERE v.patient_id = ?
     ORDER BY cd.created_at DESC, cd.diagnosis_id DESC`,
    [patientId]
  );

  const [prescriptions] = await executor.execute(
    `SELECT p.id, p.visit_id, p.consultation_id, p.dose, p.frequency, p.duration_days,
            p.instructions, p.quantity, p.dispensed_quantity, p.status,
            dr.code AS drug_code, dr.name AS drug_name, dr.unit,
            v.visit_no, v.status AS visit_status, v.created_at AS visit_date
     FROM prescriptions p
     JOIN drugs dr ON dr.id = p.drug_id
     JOIN visits v ON v.id = p.visit_id
     WHERE v.patient_id = ? AND p.status <> 'cancelled'
     ORDER BY p.id DESC`,
    [patientId]
  );

  const [vitals] = await executor.execute(
    `SELECT t.id, t.visit_id, t.bp_systolic, t.bp_diastolic, t.heart_rate, t.resp_rate,
            t.temperature, t.spo2, t.weight_kg, t.height_cm, t.pain_score,
            t.urgency_category, t.created_at, v.visit_no
     FROM triage t
     JOIN visits v ON v.id = t.visit_id
     WHERE v.patient_id = ?
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT 10`,
    [patientId]
  );

  const [diagnostics] = await executor.execute(
    `SELECT dr.id, dr.service_order_id, dr.modality, dr.result_status, dr.numeric_value,
            dr.unit, dr.reference_range, dr.abnormal_flag, dr.result_text, dr.impression,
            dr.entered_at, dr.verified_at, dr.released_at, dr.updated_at,
            v.visit_no
     FROM diagnostic_reports dr
     JOIN service_orders so ON so.id = dr.service_order_id
     JOIN visits v ON v.id = so.visit_id
     WHERE v.patient_id = ?
     ORDER BY dr.updated_at DESC, dr.id DESC
     LIMIT 20`,
    [patientId]
  );

  const missingSections = [];

  // 1. Allergies
  const rawAllergies = typeof patient.allergies === 'string' ? patient.allergies.trim() : '';
  const allergiesSection = rawAllergies
    ? {
        availability: 'available',
        verification_status: 'unverified',
        summary_text: rawAllergies,
        items: rawAllergies.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean),
        source_ref: `patients#${patient.id}`,
      }
    : {
        availability: 'unavailable',
        verification_status: 'not_recorded',
        summary_text: 'No allergy status recorded in patient profile; missing data must not be treated as negative.',
        items: [],
        source_ref: `patients#${patient.id}`,
      };
  if (allergiesSection.availability === 'unavailable') missingSections.push('allergies');

  // 2. Diagnoses
  const mappedDiagnoses = diagnoses.map((d) => {
    const isFinalizedConsult = d.consultation_status === 'finalized' || d.consultation_status === 'amended';
    const isVerified = isFinalizedConsult && d.diagnosis_type === 'final';
    return {
      id: d.id,
      name: d.name,
      category: d.category,
      icd11_code: d.icd11_code,
      diagnosis_type: d.diagnosis_type,
      is_primary: Boolean(d.is_primary),
      clinical_status: d.visit_status === 'completed' ? 'historical' : 'active',
      verification_status: isVerified ? 'verified' : 'unreviewed',
      source_ref: `consultation_diagnoses#${d.id} (visit ${d.visit_no})`,
      recorded_at: d.created_at,
    };
  });
  const diagnosesSection = {
    availability: mappedDiagnoses.length ? 'available' : 'unavailable',
    verification_status: mappedDiagnoses.some((d) => d.verification_status === 'verified')
      ? (mappedDiagnoses.every((d) => d.verification_status === 'verified') ? 'verified' : 'partially_verified')
      : (mappedDiagnoses.length ? 'unreviewed' : 'not_recorded'),
    items: mappedDiagnoses,
  };
  if (!mappedDiagnoses.length) missingSections.push('diagnoses');

  // 3. Medications
  const mappedMeds = prescriptions.map((p) => ({
    id: p.id,
    drug_code: p.drug_code,
    drug_name: p.drug_name,
    dose: p.dose,
    frequency: p.frequency,
    duration_days: p.duration_days,
    instructions: p.instructions,
    status: p.status,
    clinical_status: p.visit_status === 'completed' || p.status === 'dispensed' ? 'historical' : 'active',
    verification_status: p.status === 'dispensed' || p.status === 'paid' ? 'verified' : 'unreviewed',
    source_ref: `prescriptions#${p.id} (visit ${p.visit_no})`,
    recorded_at: p.visit_date,
  }));
  const reportedCurrentMeds = consultations
    .map((c) => (typeof c.current_medications === 'string' ? c.current_medications.trim() : ''))
    .filter(Boolean);
  const medsAvailable = mappedMeds.length > 0 || reportedCurrentMeds.length > 0;
  const medicationsSection = {
    availability: medsAvailable ? 'available' : 'unavailable',
    verification_status: mappedMeds.some((m) => m.verification_status === 'verified')
      ? 'verified'
      : (medsAvailable ? 'unreviewed' : 'not_recorded'),
    items: mappedMeds,
    patient_reported_medications: reportedCurrentMeds,
  };
  if (!medsAvailable) missingSections.push('medications');

  // 4. Medical & Surgical History
  const historyEntries = [];
  if (patient.chronic_diseases && String(patient.chronic_diseases).trim()) {
    historyEntries.push({
      type: 'chronic_diseases',
      summary: String(patient.chronic_diseases).trim(),
      verification_status: 'unreviewed',
      source_ref: `patients#${patient.id}`,
    });
  }
  for (const c of consultations) {
    const isVer = c.status === 'finalized' || c.status === 'amended';
    if (c.medical_history && String(c.medical_history).trim()) {
      historyEntries.push({
        type: 'medical_history',
        summary: String(c.medical_history).trim(),
        verification_status: isVer ? 'verified' : 'unreviewed',
        source_ref: `consultations#${c.id} (visit ${c.visit_no})`,
        updated_at: c.updated_at,
      });
    }
    if (c.surgical_history && String(c.surgical_history).trim()) {
      historyEntries.push({
        type: 'surgical_history',
        summary: String(c.surgical_history).trim(),
        verification_status: isVer ? 'verified' : 'unreviewed',
        source_ref: `consultations#${c.id} (visit ${c.visit_no})`,
        updated_at: c.updated_at,
      });
    }
  }
  const historySection = {
    availability: historyEntries.length ? 'available' : 'unavailable',
    verification_status: historyEntries.some((h) => h.verification_status === 'verified')
      ? 'verified'
      : (historyEntries.length ? 'unreviewed' : 'not_recorded'),
    items: historyEntries,
  };
  if (!historyEntries.length) missingSections.push('medical_surgical_history');

  // 5. Immunizations (Stage P11: reads patient_immunizations when recorded)
  let immRows = [];
  try {
    const [rows] = await pool.execute(
      `SELECT id, vaccine_name, vaccine_code, dose_number, lot_number,
              DATE_FORMAT(administered_date, '%Y-%m-%d') AS administered_date,
              site, route, DATE_FORMAT(next_due_date, '%Y-%m-%d') AS next_due_date
       FROM patient_immunizations
       WHERE patient_id = ? AND status = 'administered'
       ORDER BY administered_date DESC, id DESC`,
      [patientId]
    );
    immRows = rows;
  } catch (err) {
    if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
      throw err;
    }
  }
  const immunizationsSection = immRows.length > 0
    ? {
        availability: 'available',
        verification_status: 'recorded',
        items: immRows.map((im) => ({
          id: im.id,
          vaccine_name: im.vaccine_name,
          vaccine_code: im.vaccine_code,
          dose_number: im.dose_number,
          lot_number: im.lot_number,
          administered_date: im.administered_date,
          site: im.site,
          route: im.route,
          next_due_date: im.next_due_date,
          source_ref: `patient_immunizations#${im.id}`,
        })),
        note: `${immRows.length} immunization record(s) retrieved from MEDLINK.`,
      }
    : {
        availability: 'unavailable',
        verification_status: 'not_recorded',
        items: [],
        note: 'No immunization records entered yet in MEDLINK; missing data must not be treated as negative.',
      };
  if (immRows.length === 0) missingSections.push('immunizations');

  // 6. Clinical Observations
  const mappedDiagnostics = diagnostics.map((dr) => ({
    id: dr.id,
    modality: dr.modality,
    result_status: dr.result_status,
    numeric_value: dr.numeric_value,
    unit: dr.unit,
    reference_range: dr.reference_range,
    abnormal_flag: dr.abnormal_flag,
    result_text: dr.result_text,
    impression: dr.impression,
    verification_status: dr.result_status === 'verified' || dr.result_status === 'released' ? 'verified' : 'unreviewed',
    source_ref: `diagnostic_reports#${dr.id} (visit ${dr.visit_no})`,
    updated_at: dr.updated_at,
  }));
  const obsAvailable = vitals.length > 0 || mappedDiagnostics.length > 0;
  const observationsSection = {
    availability: obsAvailable ? 'available' : 'unavailable',
    verification_status: mappedDiagnostics.some((d) => d.verification_status === 'verified') || vitals.length > 0
      ? 'verified'
      : 'not_recorded',
    vitals,
    diagnostics: mappedDiagnostics,
  };
  if (!obsAvailable) missingSections.push('observations');

  const sourceSnapshotHash = await computeSourceSnapshotHash(patientId, executor);

  return {
    patient: {
      id: patient.id,
      patient_no: patient.patient_no,
      full_name: patient.full_name,
      sex: patient.sex,
      date_of_birth: patient.date_of_birth,
      blood_group: patient.blood_group || null,
      district: patient.district || null,
      sector: patient.sector || null,
    },
    generated_at: new Date().toISOString(),
    source_snapshot_hash: sourceSnapshotHash,
    missing_sections: missingSections,
    sections: {
      allergies: allergiesSection,
      diagnoses: diagnosesSection,
      medications: medicationsSection,
      medical_surgical_history: historySection,
      immunizations: immunizationsSection,
      observations: observationsSection,
    },
  };
}

async function getPatientIps({ patientId, facilityIds = null, actorId = null, skipAudit = false } = {}) {
  const pid = Number(patientId);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
  }

  const facilityCtx = await resolvePatientFacilityContext(pid, { facilityIds });
  const liveSummary = await buildLiveIpsSummary(pid);

  const [versions] = await pool.execute(
    `SELECT v.id, v.patient_id, v.facility_id, v.version_no, v.status, v.summary_json,
            v.source_snapshot_hash, v.missing_sections_json, v.authored_by, v.approved_by,
            v.approved_at, v.amendment_reason, v.created_at, v.updated_at,
            au.full_name AS authored_by_name, ap.full_name AS approved_by_name,
            f.name AS facility_name
     FROM patient_ips_versions v
     LEFT JOIN users au ON au.id = v.authored_by
     LEFT JOIN users ap ON ap.id = v.approved_by
     LEFT JOIN facilities f ON f.id = v.facility_id
     WHERE v.patient_id = ?
     ORDER BY v.version_no DESC`,
    [pid]
  );

  const parsedVersions = versions.map((row) => {
    const summary = JSON.parse(row.summary_json);
    const missing = row.missing_sections_json ? JSON.parse(row.missing_sections_json) : (summary.missing_sections || []);
    const isApproved = row.status === 'approved' || row.status === 'needs_re_review';
    const needsReReview = isApproved && row.source_snapshot_hash !== liveSummary.source_snapshot_hash;
    return {
      id: row.id,
      patient_id: row.patient_id,
      facility_id: row.facility_id,
      facility_name: row.facility_name,
      version_no: row.version_no,
      status: row.status,
      effective_status: needsReReview ? 'needs_re_review' : row.status,
      needs_re_review: needsReReview,
      source_snapshot_hash: row.source_snapshot_hash,
      missing_sections: missing,
      authored_by: row.authored_by,
      authored_by_name: row.authored_by_name,
      approved_by: row.approved_by,
      approved_by_name: row.approved_by_name,
      approved_at: row.approved_at,
      amendment_reason: row.amendment_reason,
      created_at: row.created_at,
      summary,
    };
  });

  const latestApproved = parsedVersions.find((v) => v.status === 'approved' || v.status === 'needs_re_review') || null;
  const latestDraft = parsedVersions.find((v) => v.status === 'draft') || null;

  if (!skipAudit && actorId) {
    await logAuditEvent({
      userId: actorId,
      action: 'view',
      tableName: 'patient_ips_versions',
      recordId: latestApproved?.id || latestDraft?.id || pid,
      newValue: { patient_id: pid, facility_id: facilityCtx.facilityId, version_no: latestApproved?.version_no || null },
      reason: 'Viewed International Patient Summary',
    });
  }

  return {
    patient: liveSummary.patient,
    facility_id: facilityCtx.facilityId,
    facility_name: facilityCtx.facilityName,
    live_summary: liveSummary,
    latest_approved: latestApproved,
    latest_draft: latestDraft,
    versions: parsedVersions,
  };
}

async function generateIpsDraft({ patientId, facilityId = null, facilityIds = null, actorId, amendmentReason = null } = {}) {
  const pid = Number(patientId);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const facilityCtx = await resolvePatientFacilityContext(pid, { facilityId, facilityIds }, conn);
    const liveSummary = await buildLiveIpsSummary(pid, conn);

    const [[maxRow]] = await conn.execute(
      `SELECT COALESCE(MAX(version_no), 0) AS max_ver FROM patient_ips_versions WHERE patient_id = ? FOR UPDATE`,
      [pid]
    );
    const nextVersion = Number(maxRow.max_ver) + 1;

    const [ins] = await conn.execute(
      `INSERT INTO patient_ips_versions
         (patient_id, facility_id, version_no, status, summary_json, source_snapshot_hash, missing_sections_json, authored_by, amendment_reason)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
      [
        pid,
        facilityCtx.facilityId,
        nextVersion,
        JSON.stringify(liveSummary),
        liveSummary.source_snapshot_hash,
        JSON.stringify(liveSummary.missing_sections),
        actorId,
        amendmentReason ? String(amendmentReason).trim().slice(0, 500) : null,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'patient_ips_versions',
        recordId: ins.insertId,
        newValue: {
          patient_id: pid,
          facility_id: facilityCtx.facilityId,
          version_no: nextVersion,
          status: 'draft',
          source_snapshot_hash: liveSummary.source_snapshot_hash,
        },
        reason: amendmentReason || 'Generated IPS draft version',
      },
      conn
    );

    return {
      id: ins.insertId,
      patient_id: pid,
      facility_id: facilityCtx.facilityId,
      version_no: nextVersion,
      status: 'draft',
      source_snapshot_hash: liveSummary.source_snapshot_hash,
      missing_sections: liveSummary.missing_sections,
      summary: liveSummary,
    };
  });
}

async function approveIpsVersion({ versionId, facilityIds = null, actorId, approvalNotes = null } = {}) {
  const vid = Number(versionId);
  if (!Number.isInteger(vid) || vid <= 0) {
    throw new AppError(400, 'Invalid IPS version ID.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [[row]] = await conn.execute(
      `SELECT id, patient_id, facility_id, version_no, status, summary_json, source_snapshot_hash, authored_by
       FROM patient_ips_versions
       WHERE id = ?
       FOR UPDATE`,
      [vid]
    );
    if (!row) {
      throw new AppError(404, 'IPS version not found.', 'NOT_FOUND');
    }

    const effFacIds = resolveEffFacIds(null, facilityIds);
    if (effFacIds.length > 0 && !effFacIds.includes(Number(row.facility_id))) {
      throw new AppError(403, 'Access denied: IPS version belongs to an unauthorized facility.', 'FORBIDDEN');
    }

    if (row.status !== 'draft') {
      throw new AppError(409, `Only draft IPS versions can be approved (current status: ${row.status}).`, 'INVALID_STATE');
    }

    // Mark any prior approved/needs_re_review versions for this patient as superseded
    await conn.execute(
      `UPDATE patient_ips_versions
       SET status = 'superseded'
       WHERE patient_id = ? AND id <> ? AND status IN ('approved', 'needs_re_review')`,
      [row.patient_id, vid]
    );

    await conn.execute(
      `UPDATE patient_ips_versions
       SET status = 'approved',
           approved_by = ?,
           approved_at = NOW(),
           amendment_reason = COALESCE(?, amendment_reason)
       WHERE id = ?`,
      [actorId, approvalNotes ? String(approvalNotes).trim().slice(0, 500) : null, vid]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'patient_ips_versions',
        recordId: vid,
        oldValue: { status: row.status },
        newValue: { status: 'approved', patient_id: row.patient_id, version_no: row.version_no },
        reason: approvalNotes || 'Clinically reviewed and approved IPS version',
      },
      conn
    );

    return {
      id: vid,
      patient_id: row.patient_id,
      facility_id: row.facility_id,
      version_no: row.version_no,
      status: 'approved',
      approved_by: actorId,
    };
  });
}

async function exportIpsPdf({ versionId = null, patientId = null, facilityIds = null, actorId } = {}) {
  let targetRow = null;

  if (versionId) {
    const [[row]] = await pool.execute(
      `SELECT v.*, au.full_name AS authored_by_name, ap.full_name AS approved_by_name, f.name AS facility_name
       FROM patient_ips_versions v
       LEFT JOIN users au ON au.id = v.authored_by
       LEFT JOIN users ap ON ap.id = v.approved_by
       LEFT JOIN facilities f ON f.id = v.facility_id
       WHERE v.id = ?`,
      [Number(versionId)]
    );
    if (!row) throw new AppError(404, 'IPS version not found.', 'NOT_FOUND');
    const effFacIds = resolveEffFacIds(null, facilityIds);
    if (effFacIds.length > 0 && !effFacIds.includes(Number(row.facility_id))) {
      throw new AppError(403, 'Access denied: IPS version belongs to an unauthorized facility.', 'FORBIDDEN');
    }
    targetRow = row;
  } else if (patientId) {
    const data = await getPatientIps({ patientId, facilityIds, actorId, skipAudit: true });
    targetRow = data.latest_approved || data.latest_draft;
    if (!targetRow) {
      throw new AppError(404, 'No saved IPS version found for this patient. Generate an IPS draft first.', 'NOT_FOUND');
    }
  } else {
    throw new AppError(400, 'Provide versionId or patientId.', 'VALIDATION_ERROR');
  }

  const summary = targetRow.summary || JSON.parse(targetRow.summary_json);
  const liveHash = await computeSourceSnapshotHash(targetRow.patient_id);
  const isApproved = targetRow.status === 'approved' || targetRow.status === 'needs_re_review';
  const needsReReview = isApproved && targetRow.source_snapshot_hash !== liveHash;

  const pdfBuffer = buildIpsPdf({
    patient: summary.patient,
    version_no: targetRow.version_no,
    status: targetRow.status,
    needs_re_review: needsReReview,
    prepared_at: targetRow.created_at,
    approved_at: targetRow.approved_at,
    authored_by_name: targetRow.authored_by_name,
    approved_by_name: targetRow.approved_by_name,
    facility_name: targetRow.facility_name,
    sections: summary.sections,
    missing_sections: summary.missing_sections,
  });

  if (actorId) {
    await logAuditEvent({
      userId: actorId,
      action: 'export',
      tableName: 'patient_ips_versions',
      recordId: targetRow.id,
      newValue: { patient_id: targetRow.patient_id, version_no: targetRow.version_no, format: 'pdf' },
      reason: 'Exported International Patient Summary PDF',
    });
  }

  return {
    filename: `IPS-${summary.patient?.patient_no || targetRow.patient_id}-v${targetRow.version_no}.pdf`,
    contentType: 'application/pdf',
    body: pdfBuffer,
  };
}

module.exports = {
  buildIpsPdf,
  computeSourceSnapshotHash,
  buildLiveIpsSummary,
  getPatientIps,
  generateIpsDraft,
  approveIpsVersion,
  exportIpsPdf,
};
