const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const managementOps = require('./managementOperations.service');
const managementFinance = require('./managementFinance.service');
const stage5c = require('./stage5cDashboards.service');
const stage5d = require('./stage5dWorkforce.service');
const hrPayroll = require('./hrPayroll.service');
const procurement = require('./procurement.service');
const accounting = require('./accounting.service');
const billing = require('./billing.service');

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

function facInSql(col, effFacIds, params) {
  if (!Array.isArray(effFacIds)) return '';
  if (effFacIds.length === 0) return ' AND 1=0';
  params.push(...effFacIds);
  return ` AND ${col} IN (${effFacIds.map(() => '?').join(',')})`;
}

function hasAnyPerm(user, perms) {
  const set = new Set(Array.isArray(user?.permissions) ? user.permissions : []);
  return perms.some((p) => set.has(p));
}

// ============================================================================
// MODULE A — UNIFIED HOSPITAL OPERATIONS DASHBOARD
// ============================================================================

async function getUnifiedOperationsDashboard({ user, facilityId = null, facilityIds = null, departmentId = null, from = null, to = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const effectiveFacParam = facilityId || (Array.isArray(effFacIds) && effFacIds.length === 1 ? effFacIds[0] : null);

  const canFinance = hasAnyPerm(user, ['finance.reports.view', 'finance.approve', 'finance.view']);
  const canHr = hasAnyPerm(user, ['hr.staff.view', 'hr.staff.manage', 'hr.shifts.view', 'ops.overview.view']);
  const canProc = hasAnyPerm(user, ['procurement.view', 'inventory.view', 'finance.view', 'ops.overview.view']);

  const [patientOps, hrDash, coverage, alerts, financeOverview, procDash, apDash, invDash] = await Promise.all([
    managementOps.getManagementOverview({
      userId: user.id,
      roles: user.roles || [user.role],
      facilityId: effectiveFacParam,
      departmentId,
      from,
      to,
    }).catch(() => null),
    canHr ? stage5c.getHrDashboard({ facilityId, facilityIds: effFacIds, departmentId, from, to }).catch(() => null) : null,
    canHr ? stage5d.getCoverageReport({ facilityId, facilityIds: effFacIds, departmentId }).catch(() => null) : null,
    canHr ? stage5d.getWorkforceAlerts({ facilityId, facilityIds: effFacIds, departmentId }).catch(() => null) : null,
    canFinance ? managementFinance.getManagementOverview({ facilityId, facilityIds: effFacIds, from, to }).catch(() => null) : null,
    canProc ? stage5c.getProcurementDashboard({ facilityId, facilityIds: effFacIds, departmentId, from, to }).catch(() => null) : null,
    canProc ? stage5c.getSupplierApDashboard({ facilityId, facilityIds: effFacIds, from, to }).catch(() => null) : null,
    canProc ? stage5c.getInventoryPurchasingDashboard({ facilityId, facilityIds: effFacIds, from, to }).catch(() => null) : null,
  ]);

  return {
    generated_at: new Date().toISOString(),
    period: { from: from || null, to: to || null },
    patient_operations: patientOps,
    workforce_operations: {
      workforce: hrDash?.workforce || null,
      attendance: hrDash?.attendance || null,
      leave: hrDash?.leave || null,
      shift_coverage: coverage?.items || [],
      unapproved_overtime_count: alerts?.unapproved_overtime?.length || 0,
      credential_alerts_count: alerts?.credential_alerts?.length || 0,
    },
    financial_operations: canFinance
      ? financeOverview
      : { restricted: true, reason: 'User lacks finance.reports.view / finance.approve permission.' },
    inventory_and_procurement: {
      procurement: procDash,
      supplier_ap: apDash?.ap_summary || null,
      low_stock_drugs_count: invDash?.low_stock?.drugs?.length || 0,
      low_stock_consumables_count: invDash?.low_stock?.consumables?.length || 0,
      unvalued_sku_count: invDash?.valuation?.unvalued_sku_count || 0,
      missing_cost_disclosure: invDash?.valuation?.missing_cost_disclosure || null,
    },
  };
}

// ============================================================================
// MODULE B — DEPARTMENT MANAGEMENT & OPERATIONAL OVERSIGHT
// ============================================================================

async function getDepartmentOversight({ user, departmentId, facilityId = null, facilityIds = null, from = null, to = null } = {}) {
  if (!departmentId) {
    throw new AppError(400, 'department_id is required.', 'VALIDATION_ERROR');
  }
  const [[dept]] = await pool.execute(`SELECT id, facility_id, name, type, is_active FROM departments WHERE id = ?`, [Number(departmentId)]);
  if (!dept) throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');

  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  if (Array.isArray(effFacIds) && !effFacIds.includes(Number(dept.facility_id))) {
    throw new AppError(403, 'Access denied to department outside your authorized facility scope.', 'FORBIDDEN');
  }

  // Enforce department-level assignment for department_head unless org/facility-wide executive
  const roles = new Set((user.roles || [user.role]).map((r) => String(r).toLowerCase()));
  const isExecutive = roles.has('managing_director') || roles.has('director_of_finance') || roles.has('hr_manager') || roles.has('admin');
  if (!isExecutive && roles.has('department_head')) {
    const assigned = await managementOps.getUserAssignedDepartments(user.id);
    if (Array.isArray(assigned) && assigned.length > 0 && !assigned.some((d) => Number(d) === Number(departmentId))) {
      throw new AppError(403, 'Department manager access is restricted to assigned departments.', 'DEPARTMENT_FORBIDDEN');
    }
  }

  const [[staffAgg]] = await pool.execute(
    `SELECT COUNT(*) AS total_staff, SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_staff
     FROM hr_employees WHERE department_id = ?`,
    [Number(departmentId)]
  );
  const [[visitAgg]] = await pool.execute(
    `SELECT COUNT(DISTINCT v.id) AS total_visits,
            COUNT(DISTINCT CASE WHEN v.status IN ('registered','triaged','waiting_doctor','in_consultation') THEN v.id ELSE NULL END) AS active_visits
     FROM visit_queues vq
     JOIN visits v ON v.id = vq.visit_id
     WHERE vq.department_id = ?`,
    [Number(departmentId)]
  );
  const [[incidentAgg]] = await pool.execute(
    `SELECT COUNT(*) AS total_incidents, SUM(CASE WHEN investigation_status <> 'closed' THEN 1 ELSE 0 END) AS open_incidents
     FROM clinical_incidents
     WHERE department_id = ?`,
    [Number(departmentId)]
  );
  const [[prAgg]] = await pool.execute(
    `SELECT COUNT(*) AS total_prs, SUM(CASE WHEN status IN ('draft','submitted') THEN 1 ELSE 0 END) AS pending_prs
     FROM procurement_purchase_requests WHERE department_id = ?`,
    [Number(departmentId)]
  );

  const coverage = await stage5d.getCoverageReport({ facilityId: dept.facility_id, departmentId: Number(departmentId) });

  return {
    generated_at: new Date().toISOString(),
    department: dept,
    staff: {
      total_staff: Number(staffAgg?.total_staff || 0),
      active_staff: Number(staffAgg?.active_staff || 0),
    },
    visits: {
      total_visits: Number(visitAgg?.total_visits || 0),
      active_visits: Number(visitAgg?.active_visits || 0),
    },
    incidents: {
      total_incidents: Number(incidentAgg?.total_incidents || 0),
      open_incidents: Number(incidentAgg?.open_incidents || 0),
    },
    procurement: {
      total_prs: Number(prAgg?.total_prs || 0),
      pending_prs: Number(prAgg?.pending_prs || 0),
    },
    shift_coverage: coverage.items || [],
  };
}

// ============================================================================
// MODULE C — CENTRALIZED OPERATIONAL APPROVAL CENTER
// ============================================================================

const APPROVAL_TYPE_PERMS = {
  leave_request: ['hr.approve'],
  overtime_request: ['hr.approve'],
  payroll_run: ['payroll.approve'],
  purchase_request: ['procurement.approve'],
  purchase_order: ['procurement.approve'],
  ap_bill: ['finance.approve'],
  payment: ['finance.payments.approve'],
};

async function listPendingApprovals({ user, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const items = [];

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.leave_request)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT lr.id, lr.facility_id, f.name AS facility_name, d.name AS department_name,
              e.full_name AS subject_name, u.full_name AS requester_name, lr.requested_by AS requester_id,
              lr.created_at AS submitted_at, CONCAT(lt.name, ' (', lr.days_requested, 'd)') AS summary
       FROM hr_leave_requests lr
       JOIN hr_employees e ON e.id = lr.employee_id
       JOIN hr_leave_types lt ON lt.id = lr.leave_type_id
       JOIN facilities f ON f.id = lr.facility_id
       LEFT JOIN departments d ON d.id = lr.department_id
       LEFT JOIN users u ON u.id = lr.requested_by
       WHERE lr.status = 'pending'${facInSql('lr.facility_id', effFacIds, p)}
       ORDER BY lr.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'leave_request', reference_no: `LV-${r.id}`, ...r });
  }

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.overtime_request)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT o.id, o.facility_id, f.name AS facility_name, d.name AS department_name,
              e.full_name AS subject_name, u.full_name AS requester_name, o.requested_by AS requester_id,
              o.created_at AS submitted_at, CONCAT(o.requested_hours, ' hrs on ', o.work_date) AS summary
       FROM hr_overtime_requests o
       JOIN hr_employees e ON e.id = o.employee_id
       JOIN facilities f ON f.id = o.facility_id
       LEFT JOIN departments d ON d.id = o.department_id
       LEFT JOIN users u ON u.id = o.requested_by
       WHERE o.status = 'pending'${facInSql('o.facility_id', effFacIds, p)}
       ORDER BY o.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'overtime_request', reference_no: `OT-${r.id}`, ...r });
  }

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.payroll_run)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT pr.id, pr.facility_id, f.name AS facility_name, NULL AS department_name,
              pr.run_no AS subject_name, u.full_name AS requester_name, pr.prepared_by AS requester_id,
              pr.created_at AS submitted_at, CONCAT('Gross ', pr.total_gross, ' / Net ', pr.total_net_pay) AS summary
       FROM payroll_runs pr
       JOIN facilities f ON f.id = pr.facility_id
       LEFT JOIN users u ON u.id = pr.prepared_by
       WHERE pr.status = 'draft'${facInSql('pr.facility_id', effFacIds, p)}
       ORDER BY pr.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'payroll_run', reference_no: r.subject_name, ...r });
  }

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.purchase_request)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT pr.id, pr.facility_id, f.name AS facility_name, d.name AS department_name,
              pr.pr_no AS subject_name, u.full_name AS requester_name, pr.requested_by AS requester_id,
              pr.created_at AS submitted_at, COALESCE(pr.justification, pr.priority) AS summary
       FROM procurement_purchase_requests pr
       JOIN facilities f ON f.id = pr.facility_id
       LEFT JOIN departments d ON d.id = pr.department_id
       LEFT JOIN users u ON u.id = pr.requested_by
       WHERE pr.status IN ('draft','submitted')${facInSql('pr.facility_id', effFacIds, p)}
       ORDER BY pr.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'purchase_request', reference_no: r.subject_name, ...r });
  }

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.purchase_order)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT po.id, po.facility_id, f.name AS facility_name, NULL AS department_name,
              po.po_no AS subject_name, u.full_name AS requester_name, po.created_by AS requester_id,
              po.created_at AS submitted_at, CONCAT(v.name, ' — ', po.total_amount) AS summary
       FROM procurement_purchase_orders po
       JOIN facilities f ON f.id = po.facility_id
       JOIN ap_vendors v ON v.id = po.vendor_id
       LEFT JOIN users u ON u.id = po.created_by
       WHERE po.status = 'draft'${facInSql('po.facility_id', effFacIds, p)}
       ORDER BY po.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'purchase_order', reference_no: r.subject_name, ...r });
  }

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.ap_bill)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT b.id, b.facility_id, f.name AS facility_name, NULL AS department_name,
              b.bill_no AS subject_name, u.full_name AS requester_name, b.created_by AS requester_id,
              b.created_at AS submitted_at, CONCAT(v.name, ' — ', b.total_amount) AS summary
       FROM ap_bills b
       LEFT JOIN facilities f ON f.id = b.facility_id
       JOIN ap_vendors v ON v.id = b.vendor_id
       LEFT JOIN users u ON u.id = b.created_by
       WHERE b.status = 'pending_approval'${facInSql('b.facility_id', effFacIds, p)}
       ORDER BY b.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'ap_bill', reference_no: r.subject_name, ...r });
  }

  if (hasAnyPerm(user, APPROVAL_TYPE_PERMS.payment)) {
    const p = [];
    const [rows] = await pool.execute(
      `SELECT pay.id, pay.facility_id, f.name AS facility_name, NULL AS department_name,
              pay.receipt_no AS subject_name, u.full_name AS requester_name, pay.received_by AS requester_id,
              pay.paid_at AS submitted_at, CONCAT(pay.method, ' — ', pay.amount) AS summary
       FROM payments pay
       LEFT JOIN facilities f ON f.id = pay.facility_id
       LEFT JOIN users u ON u.id = pay.received_by
       WHERE pay.approval_status = 'pending_approval'${facInSql('pay.facility_id', effFacIds, p)}
       ORDER BY pay.id DESC LIMIT 50`,
      p
    );
    for (const r of rows) items.push({ request_type: 'payment', reference_no: r.subject_name || `PAY-${r.id}`, ...r });
  }

  return items;
}

async function decideApprovalItem({ user, requestType, recordId, decision, reason = null, facilityIds = null, requestMeta = {} }) {
  const reqPerms = APPROVAL_TYPE_PERMS[requestType];
  if (!reqPerms) throw new AppError(400, 'Invalid approval request_type.', 'VALIDATION_ERROR');
  if (!hasAnyPerm(user, reqPerms)) {
    throw new AppError(403, `You lack permission (${reqPerms.join(', ')}) for ${requestType}.`, 'FORBIDDEN');
  }
  if (!['approved', 'rejected'].includes(decision)) {
    throw new AppError(400, 'decision must be approved or rejected.', 'VALIDATION_ERROR');
  }
  if (decision === 'rejected' && (!reason || String(reason).trim().length < 3)) {
    throw new AppError(400, 'A rejection reason is required.', 'REASON_REQUIRED');
  }

  // Facility scope check on source record
  const tableByType = {
    leave_request: 'hr_leave_requests',
    overtime_request: 'hr_overtime_requests',
    payroll_run: 'payroll_runs',
    purchase_request: 'procurement_purchase_requests',
    purchase_order: 'procurement_purchase_orders',
    ap_bill: 'ap_bills',
    payment: 'payments',
  };
  const [[srcRow]] = await pool.execute(`SELECT id, facility_id FROM ${tableByType[requestType]} WHERE id = ?`, [Number(recordId)]);
  if (!srcRow) throw new AppError(404, 'Approval target record not found.', 'NOT_FOUND');
  if (Array.isArray(facilityIds) && srcRow.facility_id && !facilityIds.includes(Number(srcRow.facility_id))) {
    throw new AppError(403, 'Access denied to record outside your authorized facility scope.', 'FORBIDDEN');
  }

  // Delegate to authoritative module service (preserving all SoD, GL & duplicate checks)
  if (requestType === 'leave_request') {
    return hrPayroll.reviewLeave({ leaveId: Number(recordId), decision, decisionReason: reason, actorId: user.id, requestMeta });
  }
  if (requestType === 'overtime_request') {
    return stage5d.reviewOvertime({ overtimeId: Number(recordId), decision, decisionReason: reason, actorId: user.id, requestMeta });
  }
  if (requestType === 'payroll_run') {
    if (decision !== 'approved') throw new AppError(400, 'Payroll run approval center supports approved decision only.', 'VALIDATION_ERROR');
    return hrPayroll.approvePayrollRun({ runId: Number(recordId), actorId: user.id, requestMeta });
  }
  if (requestType === 'purchase_request') {
    return procurement.reviewPurchaseRequest({ prId: Number(recordId), decision, decisionReason: reason, actorId: user.id, requestMeta });
  }
  if (requestType === 'purchase_order') {
    if (decision !== 'approved') throw new AppError(400, 'Purchase order approval center supports approved decision only.', 'VALIDATION_ERROR');
    return procurement.approvePurchaseOrder({ poId: Number(recordId), actorId: user.id, requestMeta });
  }
  if (requestType === 'ap_bill') {
    if (decision !== 'approved') throw new AppError(400, 'AP bill approval center supports approved decision only.', 'VALIDATION_ERROR');
    return accounting.approveApBill({ billId: Number(recordId), decisionReason: reason, actorId: user.id, requestMeta });
  }
  if (requestType === 'payment') {
    if (decision === 'approved') {
      return billing.approvePayment({ paymentId: Number(recordId), notes: reason, actorId: user.id, actorRoles: user.roles || [user.role], requestMeta });
    }
    return billing.rejectPayment({ paymentId: Number(recordId), reason, actorId: user.id, requestMeta });
  }
  throw new AppError(400, 'Unsupported request_type.', 'VALIDATION_ERROR');
}

// ============================================================================
// MODULE D — OPERATIONAL ALERTS & ESCALATION
// ============================================================================

async function syncOperationalAlerts({ facilityId = null, facilityIds = null, actorId, requestMeta = {} } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const candidates = [];

  // 1. Understaffed shift targets (from Stage 5D coverage)
  const cov = await stage5d.getCoverageReport({ facilityId, facilityIds: effFacIds });
  for (const c of (cov.items || []).filter((i) => i.is_understaffed)) {
    candidates.push({
      facilityId: c.facility_id,
      departmentId: c.department_id,
      alertType: 'understaffed_shift',
      severity: 'high',
      sourceTable: 'hr_staffing_targets',
      sourceId: c.target_id,
      sourceKey: `understaffed:${c.target_id}:${cov.date}`,
      title: `Understaffed ${c.shift_type} shift in ${c.department_name}`,
      description: `Required ${c.required_count} ${c.required_role}; assigned ${c.assigned_count} (gap ${c.gap}).`,
      assignedRole: 'hr_manager',
    });
  }

  // 2. Expiring/expired staff credentials
  const wfAlerts = await stage5d.getWorkforceAlerts({ facilityId, facilityIds: effFacIds });
  for (const cr of (wfAlerts.credential_alerts || [])) {
    candidates.push({
      facilityId: facilityId || (Array.isArray(effFacIds) && effFacIds.length === 1 ? effFacIds[0] : 1),
      departmentId: null,
      alertType: 'credential_expiry',
      severity: cr.verification_status === 'expired' ? 'critical' : 'medium',
      sourceTable: 'hr_staff_credentials',
      sourceId: cr.id,
      sourceKey: `cred:${cr.id}`,
      title: `Credential alert for ${cr.full_name}: ${cr.award_name}`,
      description: `Status: ${cr.verification_status}; Expiry: ${cr.expiry_date || 'N/A'}`,
      assignedRole: 'hr_manager',
    });
  }

  // 3. Pending purchase requests
  const pParams = [];
  const [pendingPrs] = await pool.execute(
    `SELECT id, facility_id, department_id, pr_no, priority FROM procurement_purchase_requests
     WHERE status IN ('draft','submitted')${facInSql('facility_id', effFacIds, pParams)} LIMIT 30`,
    pParams
  );
  for (const pr of pendingPrs) {
    candidates.push({
      facilityId: pr.facility_id,
      departmentId: pr.department_id || null,
      alertType: 'pending_procurement',
      severity: pr.priority === 'urgent' || pr.priority === 'high' ? 'high' : 'low',
      sourceTable: 'procurement_purchase_requests',
      sourceId: pr.id,
      sourceKey: `pr:${pr.id}`,
      title: `Pending Purchase Request ${pr.pr_no}`,
      description: `Priority: ${pr.priority}`,
      assignedRole: 'managing_director',
    });
  }

  // 4. Open unpaid AP bills
  const bParams = [];
  const [openBills] = await pool.execute(
    `SELECT id, facility_id, bill_no, total_amount, paid_amount, due_date FROM ap_bills
     WHERE status IN ('approved','partial') AND due_date < CURDATE()${facInSql('facility_id', effFacIds, bParams)} LIMIT 30`,
    bParams
  );
  for (const b of openBills) {
    candidates.push({
      facilityId: b.facility_id || 1,
      departmentId: null,
      alertType: 'overdue_ap_bill',
      severity: 'high',
      sourceTable: 'ap_bills',
      sourceId: b.id,
      sourceKey: `apbill:${b.id}`,
      title: `Overdue Supplier Bill ${b.bill_no}`,
      description: `Outstanding: ${Number(b.total_amount) - Number(b.paid_amount)} (Due ${b.due_date})`,
      assignedRole: 'director_of_finance',
    });
  }

  let createdCount = 0;
  await withTransaction(async (conn) => {
    for (const c of candidates) {
      const [ins] = await conn.execute(
        `INSERT IGNORE INTO operational_alerts
           (facility_id, department_id, alert_type, severity, source_table, source_id, source_key, status, title, description, assigned_role)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        [c.facilityId, c.departmentId, c.alertType, c.severity, c.sourceTable, c.sourceId, c.sourceKey, c.title, c.description, c.assignedRole]
      );
      if (ins.affectedRows > 0) {
        createdCount += 1;
        await conn.execute(
          `INSERT INTO operational_alert_events (alert_id, action, notes, actor_id) VALUES (?, 'created', ?, ?)`,
          [ins.insertId, c.description || c.title, actorId]
        );
      }
    }
    if (createdCount > 0) {
      await logAuditEvent({ userId: actorId, action: 'create', tableName: 'operational_alerts', recordId: 0, newValue: { synced_created: createdCount }, ...requestMeta }, conn);
    }
  });

  return { evaluated_candidates: candidates.length, newly_created: createdCount };
}

async function listOperationalAlerts({ facilityId = null, facilityIds = null, departmentId = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1' + facInSql('a.facility_id', effFacIds, params);
  if (departmentId) {
    where += ' AND a.department_id = ?';
    params.push(Number(departmentId));
  }
  if (status) {
    where += ' AND a.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT a.*, f.name AS facility_name, d.name AS department_name
     FROM operational_alerts a
     JOIN facilities f ON f.id = a.facility_id
     LEFT JOIN departments d ON d.id = a.department_id
     ${where}
     ORDER BY FIELD(a.status,'escalated','open','acknowledged','resolved'), FIELD(a.severity,'critical','high','medium','low'), a.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function transitionAlert({ alertId, action, notes = null, actorId, facilityIds = null, requestMeta = {} }) {
  if (!['acknowledged', 'escalated', 'resolved'].includes(action)) {
    throw new AppError(400, 'action must be acknowledged, escalated, or resolved.', 'VALIDATION_ERROR');
  }
  if (action === 'resolved' && (!notes || String(notes).trim().length < 3)) {
    throw new AppError(400, 'resolution_notes are required when resolving an alert.', 'REASON_REQUIRED');
  }
  return withTransaction(async (conn) => {
    const [[alert]] = await conn.execute(`SELECT * FROM operational_alerts WHERE id = ? FOR UPDATE`, [Number(alertId)]);
    if (!alert) throw new AppError(404, 'Operational alert not found.', 'ALERT_NOT_FOUND');
    if (Array.isArray(facilityIds) && !facilityIds.includes(Number(alert.facility_id))) {
      throw new AppError(403, 'Access denied to alert outside your facility scope.', 'FORBIDDEN');
    }
    if (alert.status === 'resolved') {
      throw new AppError(409, 'Alert is already resolved.', 'INVALID_STATUS');
    }

    if (action === 'acknowledged') {
      await conn.execute(`UPDATE operational_alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = NOW() WHERE id = ?`, [actorId, alert.id]);
    } else if (action === 'escalated') {
      await conn.execute(`UPDATE operational_alerts SET status = 'escalated', escalation_level = escalation_level + 1 WHERE id = ?`, [alert.id]);
    } else {
      await conn.execute(`UPDATE operational_alerts SET status = 'resolved', resolved_by = ?, resolved_at = NOW(), resolution_notes = ? WHERE id = ?`, [actorId, String(notes).trim().slice(0, 500), alert.id]);
    }

    await conn.execute(
      `INSERT INTO operational_alert_events (alert_id, action, notes, actor_id) VALUES (?, ?, ?, ?)`,
      [alert.id, action, notes || null, actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'operational_alerts', recordId: alert.id, newValue: { status: action, notes }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM operational_alerts WHERE id = ?`, [alert.id]);
    return updated;
  });
}

module.exports = {
  getUnifiedOperationsDashboard,
  getDepartmentOversight,
  listPendingApprovals,
  decideApprovalItem,
  syncOperationalAlerts,
  listOperationalAlerts,
  transitionAlert,
};
