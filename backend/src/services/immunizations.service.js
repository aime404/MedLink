const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

async function listPatientImmunizations({ patientId, facilityIds = null }) {
  const [[pat]] = await pool.execute(`SELECT id, registered_facility_id FROM patients WHERE id = ?`, [Number(patientId)]);
  if (!pat) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');
  if (Array.isArray(facilityIds) && facilityIds.length > 0 && pat.registered_facility_id && !facilityIds.includes(Number(pat.registered_facility_id))) {
    throw new AppError(403, 'Access denied for patient facility.', 'FORBIDDEN');
  }
  const [rows] = await pool.execute(
    `SELECT pi.*, DATE_FORMAT(pi.administered_date, '%Y-%m-%d') AS administered_date_str,
            DATE_FORMAT(pi.next_due_date, '%Y-%m-%d') AS next_due_date_str,
            u.full_name AS administered_by_name, f.name AS facility_name
     FROM patient_immunizations pi
     LEFT JOIN users u ON u.id = pi.administered_by
     LEFT JOIN facilities f ON f.id = pi.facility_id
     WHERE pi.patient_id = ?
     ORDER BY pi.administered_date DESC, pi.id DESC`,
    [Number(patientId)]
  );
  return rows;
}

async function recordImmunization({
  patientId,
  facilityId,
  visitId = null,
  vaccineName,
  vaccineCode = null,
  doseNumber = 1,
  lotNumber = null,
  administeredDate,
  site = null,
  route = null,
  nextDueDate = null,
  notes = null,
  actorId,
  facilityIds = null,
  requestMeta = {},
}) {
  if (!patientId || !vaccineName || !administeredDate) {
    throw new AppError(400, 'patient_id, vaccine_name, and administered_date are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[pat]] = await conn.execute(`SELECT id, registered_facility_id FROM patients WHERE id = ?`, [Number(patientId)]);
    if (!pat) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');
    const effFacId = Number(facilityId || pat.registered_facility_id);
    if (!effFacId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(effFacId)) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }

    const [ins] = await conn.execute(
      `INSERT INTO patient_immunizations
         (patient_id, facility_id, visit_id, vaccine_name, vaccine_code, dose_number, lot_number,
          administered_date, site, route, next_due_date, administered_by, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'administered', ?)`,
      [
        Number(patientId),
        effFacId,
        visitId ? Number(visitId) : null,
        String(vaccineName).trim().slice(0, 150),
        vaccineCode ? String(vaccineCode).trim().slice(0, 40) : null,
        Math.max(1, Number(doseNumber) || 1),
        lotNumber ? String(lotNumber).trim().slice(0, 64) : null,
        String(administeredDate).slice(0, 10),
        site ? String(site).trim().slice(0, 64) : null,
        route ? String(route).trim().slice(0, 64) : null,
        nextDueDate ? String(nextDueDate).slice(0, 10) : null,
        actorId,
        notes ? String(notes).trim().slice(0, 255) : null,
      ]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'patient_immunizations', recordId: ins.insertId, newValue: { patient_id: patientId, vaccine_name: vaccineName, dose_number: doseNumber }, ...requestMeta },
      conn
    );
    const [[row]] = await conn.execute(`SELECT * FROM patient_immunizations WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function cancelImmunization({ immunizationId, reason, actorId, facilityIds = null, requestMeta = {} }) {
  if (!reason || !String(reason).trim()) {
    throw new AppError(400, 'cancellation_reason is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[imm]] = await conn.execute(`SELECT * FROM patient_immunizations WHERE id = ? FOR UPDATE`, [Number(immunizationId)]);
    if (!imm) throw new AppError(404, 'Immunization record not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(imm.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (imm.status === 'cancelled') throw new AppError(409, 'Immunization record is already cancelled.', 'INVALID_STATUS_TRANSITION');
    await conn.execute(
      `UPDATE patient_immunizations SET status = 'cancelled', cancellation_reason = ? WHERE id = ?`,
      [String(reason).trim().slice(0, 255), imm.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'patient_immunizations', recordId: imm.id, newValue: { status: 'cancelled', reason }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM patient_immunizations WHERE id = ?`, [imm.id]);
    return updated;
  });
}

module.exports = {
  listPatientImmunizations,
  recordImmunization,
  cancelImmunization,
};
