const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

const STORAGE_ROOT = path.resolve(__dirname, '../../storage/patient_documents');
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

const VALID_DOC_TYPES = new Set([
  'consent',
  'refusal',
  'acceptance_letter',
  'xray_image',
  'radiology_image',
  'radiology_report',
  'lab_report',
  'dental_xray',
  'referral',
  'clinical_attachment',
  'other',
]);

const VALID_CONFIDENTIALITY = new Set(['standard', 'restricted', 'confidential', 'sealed']);

function detectMimeFromMagicBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mime: 'image/png', ext: '.png' };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  // PDF: %PDF-
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mime: 'application/pdf', ext: '.pdf' };
  }
  // WEBP: RIFF....WEBP
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp' };
  }
  // DICOM: DICM at offset 128
  if (buf.length >= 132 && buf.subarray(128, 132).toString('ascii') === 'DICM') {
    return { mime: 'application/dicom', ext: '.dcm' };
  }
  return null;
}

function resolveSafeStoragePath(relPath) {
  const cleanRel = String(relPath || '').replace(/^\/+/, '');
  const resolved = path.resolve(STORAGE_ROOT, cleanRel);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new AppError(400, 'Invalid document storage path.', 'INVALID_PATH');
  }
  return resolved;
}

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return null;
}

async function uploadPatientDocument({
  patientId,
  visitId = null,
  serviceOrderId = null,
  docType,
  title,
  description = null,
  originalFilename,
  contentBase64,
  confidentialityLevel = 'standard',
  facilityIds = null,
  actorId,
  requestMeta = {},
}) {
  if (!patientId || !VALID_DOC_TYPES.has(docType) || !title || !contentBase64) {
    throw new AppError(400, 'patient_id, valid doc_type, title, and content_base64 are required.', 'VALIDATION_ERROR');
  }
  if (!VALID_CONFIDENTIALITY.has(confidentialityLevel)) {
    throw new AppError(400, 'Invalid confidentiality_level.', 'VALIDATION_ERROR');
  }

  const base64Clean = String(contentBase64).replace(/^data:[^;]+;base64,/, '').trim();
  const buf = Buffer.from(base64Clean, 'base64');
  if (!buf.length) {
    throw new AppError(400, 'Uploaded file content is empty.', 'EMPTY_FILE');
  }
  if (buf.length > MAX_FILE_BYTES) {
    throw new AppError(400, `File size (${buf.length} bytes) exceeds maximum limit (${MAX_FILE_BYTES} bytes).`, 'FILE_TOO_LARGE');
  }

  const detected = detectMimeFromMagicBytes(buf);
  if (!detected) {
    throw new AppError(400, 'Unsupported or invalid file content. Allowed: PNG, JPEG, WEBP, PDF, DICOM.', 'UNSUPPORTED_FILE_TYPE');
  }

  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const safeBaseName = path.basename(String(originalFilename || `document${detected.ext}`)).slice(0, 255);

  return withTransaction(async (conn) => {
    const [[patient]] = await conn.execute(`SELECT id FROM patients WHERE id = ?`, [Number(patientId)]);
    if (!patient) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');

    let effectiveFacilityId = null;

    if (visitId) {
      const [[visit]] = await conn.execute(`SELECT id, patient_id, facility_id FROM visits WHERE id = ?`, [Number(visitId)]);
      if (!visit) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
      if (Number(visit.patient_id) !== Number(patientId)) {
        throw new AppError(400, 'Visit does not belong to the specified patient.', 'PATIENT_VISIT_MISMATCH');
      }
      effectiveFacilityId = visit.facility_id || effectiveFacilityId;
    }

    if (serviceOrderId) {
      const [[ord]] = await conn.execute(
        `SELECT so.id, so.visit_id, so.facility_id, v.patient_id
         FROM service_orders so
         JOIN visits v ON v.id = so.visit_id
         WHERE so.id = ?`,
        [Number(serviceOrderId)]
      );
      if (!ord) throw new AppError(404, 'Service order not found.', 'ORDER_NOT_FOUND');
      if (Number(ord.patient_id) !== Number(patientId)) {
        throw new AppError(400, 'Service order does not belong to the specified patient.', 'ORDER_PATIENT_MISMATCH');
      }
      if (visitId && Number(ord.visit_id) !== Number(visitId)) {
        throw new AppError(400, 'Service order does not belong to the specified visit.', 'ORDER_VISIT_MISMATCH');
      }
      effectiveFacilityId = ord.facility_id || effectiveFacilityId;
    }

    const effFacIds = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFacIds) && effectiveFacilityId && !effFacIds.includes(Number(effectiveFacilityId))) {
      throw new AppError(403, 'Access denied: patient/visit belongs to an unauthorized facility.', 'FORBIDDEN');
    }

    // Duplicate safeguard for active documents
    const [dups] = await conn.execute(
      `SELECT id FROM patient_documents
       WHERE patient_id = ? AND sha256_hash = ? AND COALESCE(service_order_id, 0) = COALESCE(?, 0) AND is_archived = 0
       LIMIT 1`,
      [Number(patientId), sha256, serviceOrderId ? Number(serviceOrderId) : null]
    );
    if (dups.length > 0) {
      throw new AppError(409, 'Identical document has already been uploaded for this patient/order.', 'DUPLICATE_DOCUMENT');
    }

    const relPath = `patient_${Number(patientId)}/${crypto.randomUUID()}${detected.ext}`;
    const absPath = resolveSafeStoragePath(relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, buf, { flag: 'wx' });

    try {
      const [ins] = await conn.execute(
        `INSERT INTO patient_documents
           (patient_id, visit_id, service_order_id, doc_type, title, description, file_path, original_filename, mime_type, file_size_bytes, sha256_hash, uploaded_by, facility_id, confidentiality_level)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          Number(patientId),
          visitId ? Number(visitId) : null,
          serviceOrderId ? Number(serviceOrderId) : null,
          docType,
          String(title).trim().slice(0, 180),
          description ? String(description).trim().slice(0, 500) : null,
          relPath,
          safeBaseName,
          detected.mime,
          buf.length,
          sha256,
          actorId,
          effectiveFacilityId,
          confidentialityLevel,
        ]
      );

      await logAuditEvent(
        {
          userId: actorId,
          action: 'create',
          tableName: 'patient_documents',
          recordId: ins.insertId,
          newValue: { patient_id: patientId, visit_id: visitId, service_order_id: serviceOrderId, doc_type: docType, mime_type: detected.mime, size: buf.length },
          ...requestMeta,
        },
        conn
      );

      const [[created]] = await conn.execute(
        `SELECT id, patient_id, visit_id, service_order_id, doc_type, title, description, original_filename, mime_type, file_size_bytes, sha256_hash, uploaded_by, facility_id, confidentiality_level, is_archived, created_at
         FROM patient_documents WHERE id = ?`,
        [ins.insertId]
      );
      return created;
    } catch (err) {
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
      throw err;
    }
  });
}

async function listPatientDocuments({ patientId = null, visitId = null, serviceOrderId = null, docType = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE pd.is_archived = 0';
  if (patientId) {
    where += ' AND pd.patient_id = ?';
    params.push(Number(patientId));
  }
  if (visitId) {
    where += ' AND pd.visit_id = ?';
    params.push(Number(visitId));
  }
  if (serviceOrderId) {
    where += ' AND pd.service_order_id = ?';
    params.push(Number(serviceOrderId));
  }
  if (docType) {
    where += ' AND pd.doc_type = ?';
    params.push(String(docType));
  }
  if (Array.isArray(effFacIds)) {
    if (effFacIds.length === 0) return [];
    where += ` AND (pd.facility_id IS NULL OR pd.facility_id IN (${effFacIds.map(() => '?').join(',')}))`;
    params.push(...effFacIds);
  }

  const [rows] = await pool.execute(
    `SELECT pd.id, pd.patient_id, pd.visit_id, pd.service_order_id, pd.doc_type, pd.title, pd.description,
            pd.original_filename, pd.mime_type, pd.file_size_bytes, pd.sha256_hash, pd.uploaded_by,
            u.full_name AS uploaded_by_name, pd.facility_id, pd.confidentiality_level, pd.created_at
     FROM patient_documents pd
     LEFT JOIN users u ON u.id = pd.uploaded_by
     ${where}
     ORDER BY pd.created_at DESC, pd.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function getDocumentContent({ documentId, facilityIds = null, actorId, actorRoles = [], requestMeta = {} }) {
  const [[doc]] = await pool.execute(`SELECT * FROM patient_documents WHERE id = ? AND is_archived = 0`, [Number(documentId)]);
  if (!doc) throw new AppError(404, 'Patient document not found.', 'DOCUMENT_NOT_FOUND');

  const effFacIds = resolveEffFacIds(null, facilityIds);
  if (Array.isArray(effFacIds) && doc.facility_id && !effFacIds.includes(Number(doc.facility_id))) {
    throw new AppError(403, 'Access denied to document outside your authorized facility scope.', 'FORBIDDEN');
  }

  if (doc.confidentiality_level === 'sealed') {
    const rolesLower = new Set((actorRoles || []).map((r) => String(r).toLowerCase()));
    if (!rolesLower.has('clinical_director') && !rolesLower.has('admin') && Number(doc.uploaded_by) !== Number(actorId)) {
      throw new AppError(403, 'Sealed document access is restricted.', 'SEALED_DOCUMENT_FORBIDDEN');
    }
  }

  const absPath = resolveSafeStoragePath(doc.file_path);
  if (!fs.existsSync(absPath)) {
    throw new AppError(404, 'Stored document file not found on disk.', 'FILE_MISSING');
  }

  await logAuditEvent({
    userId: actorId,
    action: 'view',
    tableName: 'patient_documents',
    recordId: doc.id,
    newValue: { patient_id: doc.patient_id, doc_type: doc.doc_type },
    ...requestMeta,
  });

  return {
    doc,
    buffer: fs.readFileSync(absPath),
  };
}

async function assertDentalXrayAttachedTx(conn, serviceOrderId) {
  const [[ord]] = await conn.execute(
    `SELECT so.id, so.visit_id, s.requires_dental_xray, s.name AS service_name
     FROM service_orders so
     JOIN services s ON s.id = so.service_id
     WHERE so.id = ?`,
    [Number(serviceOrderId)]
  );
  if (!ord || !Number(ord.requires_dental_xray)) return;

  const [docs] = await conn.execute(
    `SELECT id FROM patient_documents
     WHERE is_archived = 0
       AND doc_type IN ('dental_xray', 'xray_image')
       AND (service_order_id = ? OR visit_id = ?)
     LIMIT 1`,
    [ord.id, ord.visit_id]
  );
  if (docs.length === 0) {
    throw new AppError(
      409,
      `Dental X-ray attachment is required before completing '${ord.service_name}'.`,
      'DENTAL_XRAY_REQUIRED'
    );
  }
}

async function completeProcedureWithDentalCheck({ orderId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[ord]] = await conn.execute(
      `SELECT so.id, so.status, so.workflow_stage, s.service_type
       FROM service_orders so
       JOIN services s ON s.id = so.service_id
       WHERE so.id = ? FOR UPDATE`,
      [Number(orderId)]
    );
    if (!ord) throw new AppError(404, 'Service order not found.', 'ORDER_NOT_FOUND');
    if (['cancelled', 'not_performed', 'done'].includes(ord.status)) {
      throw new AppError(409, `Order in status '${ord.status}' cannot be completed.`, 'INVALID_STATUS');
    }

    await assertDentalXrayAttachedTx(conn, ord.id);

    await conn.execute(
      `UPDATE service_orders SET status = 'done', workflow_stage = 'released', result_by = ?, result_at = NOW() WHERE id = ?`,
      [actorId, ord.id]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'service_orders', recordId: ord.id, newValue: { status: 'done' }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM service_orders WHERE id = ?`, [ord.id]);
    return updated;
  });
}

module.exports = {
  STORAGE_ROOT,
  uploadPatientDocument,
  listPatientDocuments,
  getDocumentContent,
  assertDentalXrayAttachedTx,
  completeProcedureWithDentalCheck,
};
