const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { resolveAuthorizedPatientScope } = require('./patientPortal.service');

const VALID_RATINGS = ['Excellent', 'Good', 'Poor'];

function genRefNo() {
  return `FB-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

async function submitPortalFeedback({
  userId,
  requestedPatientId = null,
  facilityId = null,
  departmentId = null,
  visitId = null,
  isAnonymous = false,
  serviceCategory = 'other',
  rating,
  problemDescription = null,
  comments = null,
  suggestions = null,
  evidenceFilename = null,
  evidenceMimeType = null,
  evidenceBase64 = null,
  contactConsent = false,
  contactInfo = null,
  isConfidential = false,
  clientRequestId = null,
  requestMeta = {},
}) {
  if (!VALID_RATINGS.includes(rating)) {
    throw new AppError(400, 'rating must be Excellent, Good, or Poor.', 'VALIDATION_ERROR');
  }
  if (rating === 'Poor' && (!problemDescription || !String(problemDescription).trim())) {
    throw new AppError(400, 'problem_description is mandatory when rating is Poor.', 'PROBLEM_DESCRIPTION_REQUIRED');
  }

  let effPatientId = null;
  let effUserId = null;
  let effFacilityId = facilityId ? Number(facilityId) : null;

  if (!isAnonymous) {
    const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
    effPatientId = scope.targetPatientId;
    effUserId = userId;
    if (!effFacilityId) {
      const [[pat]] = await pool.execute(`SELECT registered_facility_id FROM patients WHERE id = ?`, [effPatientId]);
      effFacilityId = pat?.registered_facility_id || null;
    }
  } else if (!effFacilityId) {
    const [[fac]] = await pool.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
    effFacilityId = fac?.id || null;
  }

  if (!effFacilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    if (clientRequestId) {
      const [[dup]] = await conn.execute(
        `SELECT id FROM customer_feedback WHERE facility_id = ? AND client_request_id = ? LIMIT 1`,
        [effFacilityId, String(clientRequestId)]
      );
      if (dup) throw new AppError(409, 'Duplicate feedback submission.', 'DUPLICATE_FEEDBACK');
    }

    const refNo = genRefNo();
    const [ins] = await conn.execute(
      `INSERT INTO customer_feedback
         (reference_no, facility_id, department_id, visit_id, is_anonymous, patient_id, submitted_by_user_id,
          client_request_id, service_category, rating, problem_description, comments, suggestions,
          evidence_filename, evidence_mime_type, evidence_base64, contact_consent, contact_info, is_confidential, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New')`,
      [
        refNo,
        effFacilityId,
        departmentId ? Number(departmentId) : null,
        visitId ? Number(visitId) : null,
        isAnonymous ? 1 : 0,
        effPatientId,
        effUserId,
        clientRequestId || null,
        String(serviceCategory || 'other').trim().slice(0, 80),
        rating,
        problemDescription ? String(problemDescription).trim() : null,
        comments ? String(comments).trim() : null,
        suggestions ? String(suggestions).trim() : null,
        evidenceFilename || null,
        evidenceMimeType || null,
        evidenceBase64 || null,
        contactConsent ? 1 : 0,
        contactConsent && contactInfo ? String(contactInfo).trim().slice(0, 150) : null,
        isConfidential ? 1 : 0,
      ]
    );

    await conn.execute(
      `INSERT INTO customer_feedback_events (feedback_id, event_type, actor_id, notes) VALUES (?, 'submitted', ?, ?)`,
      [ins.insertId, effUserId, `Submitted ${isAnonymous ? 'anonymous' : 'identified'} ${rating} feedback`]
    );

    await logAuditEvent(
      { userId: effUserId, action: 'create', tableName: 'customer_feedback', recordId: ins.insertId, newValue: { reference_no: refNo, rating, is_anonymous: Boolean(isAnonymous) }, ...requestMeta },
      conn
    );

    const [[created]] = await conn.execute(
      `SELECT id, reference_no, facility_id, is_anonymous, service_category, rating, status, created_at FROM customer_feedback WHERE id = ?`,
      [ins.insertId]
    );
    return created;
  });
}

async function listMyPortalFeedback({ userId, requestedPatientId = null }) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const [rows] = await pool.execute(
    `SELECT cf.id, cf.reference_no, cf.facility_id, f.name AS facility_name, cf.service_category,
            cf.rating, cf.problem_description, cf.comments, cf.suggestions, cf.status,
            cf.corrective_action, cf.resolution_reason, DATE_FORMAT(cf.created_at, '%Y-%m-%d %H:%i') AS created_at_str
     FROM customer_feedback cf
     LEFT JOIN facilities f ON f.id = cf.facility_id
     WHERE cf.patient_id = ? AND cf.is_anonymous = 0
     ORDER BY cf.created_at DESC, cf.id DESC`,
    [scope.targetPatientId]
  );
  return rows;
}

async function listFeedbackQueue({ facilityIds = null, status = null, rating = null, category = null, includeConfidential = false } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND cf.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (!includeConfidential) {
    where += ' AND cf.is_confidential = 0';
  }
  if (status) {
    where += ' AND cf.status = ?';
    params.push(String(status));
  }
  if (rating) {
    where += ' AND cf.rating = ?';
    params.push(String(rating));
  }
  if (category) {
    where += ' AND cf.service_category = ?';
    params.push(String(category));
  }

  const [rows] = await pool.execute(
    `SELECT cf.id, cf.reference_no, cf.facility_id, f.name AS facility_name, cf.department_id,
            cf.is_anonymous, cf.patient_id,
            CASE WHEN cf.is_anonymous = 1 THEN 'Anonymous' ELSE p.full_name END AS patient_display,
            cf.service_category, cf.rating, cf.problem_description, cf.comments, cf.suggestions,
            cf.is_confidential, cf.status, cf.assigned_to, u.full_name AS assigned_to_name,
            cf.investigation_notes, cf.corrective_action, cf.resolution_reason,
            DATE_FORMAT(cf.created_at, '%Y-%m-%d %H:%i') AS created_at_str
     FROM customer_feedback cf
     LEFT JOIN facilities f ON f.id = cf.facility_id
     LEFT JOIN patients p ON p.id = cf.patient_id
     LEFT JOIN users u ON u.id = cf.assigned_to
     WHERE ${where}
     ORDER BY FIELD(cf.rating, 'Poor', 'Good', 'Excellent'), cf.created_at DESC`,
    params
  );
  return rows;
}

async function updateFeedbackWorkflow({
  feedbackId,
  action,
  assignedTo = null,
  investigationNotes = null,
  correctiveAction = null,
  resolutionReason = null,
  actorId,
  facilityIds = null,
  canViewConfidential = false,
  requestMeta = {},
}) {
  const allowedActions = ['review', 'assign', 'action_required', 'escalate', 'resolve', 'close'];
  if (!allowedActions.includes(action)) {
    throw new AppError(400, `action must be one of: ${allowedActions.join(', ')}.`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [[fb]] = await conn.execute(`SELECT * FROM customer_feedback WHERE id = ? FOR UPDATE`, [Number(feedbackId)]);
    if (!fb) throw new AppError(404, 'Feedback record not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(fb.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (Number(fb.is_confidential) === 1 && !canViewConfidential) {
      throw new AppError(403, 'Confidential feedback requires elevated permission.', 'FORBIDDEN');
    }

    let nextStatus = fb.status;
    let eventType = 'reviewed';
    if (action === 'review') {
      nextStatus = 'Under Review';
      eventType = 'reviewed';
    } else if (action === 'assign') {
      if (!assignedTo) throw new AppError(400, 'assigned_to is required.', 'VALIDATION_ERROR');
      nextStatus = fb.status === 'New' ? 'Under Review' : fb.status;
      eventType = 'assigned';
    } else if (action === 'action_required' || action === 'escalate') {
      nextStatus = 'Action Required';
      eventType = action === 'escalate' ? 'escalated' : 'responded';
    } else if (action === 'resolve') {
      if (!correctiveAction || !String(correctiveAction).trim()) {
        throw new AppError(400, 'corrective_action is required to resolve feedback.', 'VALIDATION_ERROR');
      }
      nextStatus = 'Resolved';
      eventType = 'resolved';
    } else if (action === 'close') {
      if (!resolutionReason || !String(resolutionReason).trim()) {
        throw new AppError(400, 'resolution_reason is required to close feedback.', 'VALIDATION_ERROR');
      }
      nextStatus = 'Closed';
      eventType = 'closed';
    }

    await conn.execute(
      `UPDATE customer_feedback
       SET status = ?,
           assigned_to = COALESCE(?, assigned_to),
           assigned_at = CASE WHEN ? IS NOT NULL THEN NOW() ELSE assigned_at END,
           investigation_notes = COALESCE(?, investigation_notes),
           corrective_action = COALESCE(?, corrective_action),
           resolution_reason = COALESCE(?, resolution_reason),
           escalated_by = CASE WHEN ? = 'escalate' THEN ? ELSE escalated_by END,
           escalated_at = CASE WHEN ? = 'escalate' THEN NOW() ELSE escalated_at END,
           resolved_by = CASE WHEN ? = 'resolve' THEN ? ELSE resolved_by END,
           resolved_at = CASE WHEN ? = 'resolve' THEN NOW() ELSE resolved_at END,
           closed_by = CASE WHEN ? = 'close' THEN ? ELSE closed_by END,
           closed_at = CASE WHEN ? = 'close' THEN NOW() ELSE closed_at END
       WHERE id = ?`,
      [
        nextStatus,
        assignedTo ? Number(assignedTo) : null,
        assignedTo ? Number(assignedTo) : null,
        investigationNotes || null,
        correctiveAction || null,
        resolutionReason || null,
        action, actorId,
        action,
        action, actorId,
        action,
        action, actorId,
        action,
        fb.id,
      ]
    );

    const noteText = resolutionReason || correctiveAction || investigationNotes || `Action: ${action}`;
    await conn.execute(
      `INSERT INTO customer_feedback_events (feedback_id, event_type, actor_id, notes) VALUES (?, ?, ?, ?)`,
      [fb.id, eventType, actorId, String(noteText).slice(0, 255)]
    );

    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'customer_feedback', recordId: fb.id, newValue: { action, status: nextStatus }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM customer_feedback WHERE id = ?`, [fb.id]);
    return updated;
  });
}

async function getFeedbackReport({ facilityIds = null, includeConfidential = false } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (!includeConfidential) {
    where += ' AND is_confidential = 0';
  }

  const [[summary]] = await pool.execute(
    `SELECT COUNT(*) AS total_feedback,
            SUM(CASE WHEN rating = 'Excellent' THEN 1 ELSE 0 END) AS excellent_count,
            SUM(CASE WHEN rating = 'Good' THEN 1 ELSE 0 END) AS good_count,
            SUM(CASE WHEN rating = 'Poor' THEN 1 ELSE 0 END) AS poor_count,
            SUM(CASE WHEN status IN ('New','Under Review','Action Required') THEN 1 ELSE 0 END) AS unresolved_count,
            COALESCE(AVG(CASE WHEN resolved_at IS NOT NULL THEN TIMESTAMPDIFF(HOUR, created_at, resolved_at) ELSE NULL END), 0) AS avg_resolution_hours
     FROM customer_feedback WHERE ${where}`,
    params
  );

  const [byCategory] = await pool.execute(
    `SELECT service_category, COUNT(*) AS count,
            SUM(CASE WHEN rating = 'Poor' THEN 1 ELSE 0 END) AS poor_count
     FROM customer_feedback WHERE ${where}
     GROUP BY service_category ORDER BY count DESC`,
    params
  );

  return { summary, by_category: byCategory };
}

module.exports = {
  submitPortalFeedback,
  listMyPortalFeedback,
  listFeedbackQueue,
  updateFeedbackWorkflow,
  getFeedbackReport,
};
