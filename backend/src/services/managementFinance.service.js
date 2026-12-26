const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { toCents, fromCents } = require('../utils/money');
const accountingService = require('./accounting.service');
const paymentGateService = require('./paymentGate.service');

const COLLECTIBLE_CLAIM_STATUSES = new Set([
  'approved',
  'partially_approved',
  'partially_settled',
  'settled',
]);

const PENDING_CLAIM_STATUSES = new Set(['draft', 'submitted', 'under_review']);

function getKigaliTodayDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Kigali',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getKigaliPeriodBounds(todayStr = getKigaliTodayDate()) {
  const [y, m, d] = todayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const mon = new Date(dt.getTime() - diffToMonday * 86400000);
  const weekStart = mon.toISOString().slice(0, 10);
  const monthStart = `${todayStr.slice(0, 7)}-01`;
  return { today: todayStr, weekStart, monthStart };
}

function normalizeDateRange(from, to) {
  const cleanFrom = from && /^\d{4}-\d{2}-\d{2}$/.test(String(from).trim()) ? String(from).trim() : null;
  const cleanTo = to && /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim()) ? String(to).trim() : null;
  if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
    throw new AppError(400, '"from" date cannot be after "to" date.', 'VALIDATION_ERROR');
  }
  return { from: cleanFrom, to: cleanTo };
}

function normalizePagination(page = 1, limit = 50, maxLimit = 250) {
  const safePage = Number.isInteger(Number(page)) && Number(page) >= 1 ? Number(page) : 1;
  const rawLimit = Number.isInteger(Number(limit)) && Number(limit) >= 1 ? Number(limit) : 50;
  const safeLimit = Math.min(rawLimit, maxLimit);
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

function buildFacilityCondition(alias, facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    const clean = facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (clean.length === 0) return { sql: '1=0', params: [] };
    return { sql: `${alias}.facility_id IN (${clean.map(() => '?').join(', ')})`, params: clean };
  }
  if (facilityId) {
    return { sql: `${alias}.facility_id = ?`, params: [Number(facilityId)] };
  }
  return { sql: '', params: [] };
}

function buildDateAndFacilityFilter(alias, dateCol, { from, to, facilityId = null, facilityIds = null, joinInvAlias = null } = {}) {
  const conds = [];
  const params = [];
  if (from) {
    conds.push(`${alias}.${dateCol} >= CONCAT(?, ' 00:00:00')`);
    params.push(from);
  }
  if (to) {
    conds.push(`${alias}.${dateCol} < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)`);
    params.push(to);
  }
  const facAlias = joinInvAlias || alias;
  const fac = buildFacilityCondition(facAlias, facilityId, facilityIds);
  if (fac.sql) {
    conds.push(fac.sql);
    params.push(...fac.params);
  }
  return {
    sql: conds.length ? ` AND ${conds.join(' AND ')}` : '',
    params,
  };
}

function computeAgingBucket(days) {
  if (days >= 1 && days <= 30) return '1_30';
  if (days >= 31 && days <= 60) return '31_60';
  if (days >= 61 && days <= 90) return '61_90';
  if (days > 90) return 'over_90';
  return 'current';
}

function addToBucketCents(buckets, bucket, cents) {
  if (bucket === 'current') buckets.current += cents;
  else if (bucket === '1_30') buckets.d1_30 += cents;
  else if (bucket === '31_60') buckets.d31_60 += cents;
  else if (bucket === '61_90') buckets.d61_90 += cents;
  else buckets.over_90 += cents;
}

async function getTrialBalanceControlMap(facilityId, effFacilityIds) {
  try {
    const tb = await accountingService.getTrialBalance({ facilityId, facilityIds: effFacilityIds });
    return Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));
  } catch {
    return {};
  }
}

async function getManagementOverview({ from = null, to = null, facilityId = null, facilityIds = null } = {}) {
  const range = normalizeDateRange(from, to);
  const facId = facilityId ? Number(facilityId) : null;
  const effFacilityIds = Array.isArray(facilityIds) ? facilityIds.map(Number) : (facId ? [facId] : null);
  const kigaliBounds = getKigaliPeriodBounds();

  const invFilter = buildDateAndFacilityFilter('i', 'created_at', { ...range, facilityId: facId, facilityIds: effFacilityIds });
  const [[invRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS invoice_count,
       COALESCE(SUM(i.total_amount), 0) AS total_invoiced,
       COALESCE(SUM(i.patient_amount), 0) AS patient_responsibility,
       COALESCE(SUM(i.insurance_amount), 0) AS insurer_responsibility
     FROM invoices i
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
     ${invFilter.sql}`,
    invFilter.params
  );

  const payFilter = buildDateAndFacilityFilter('p', 'paid_at', { ...range, facilityId: facId, facilityIds: effFacilityIds, joinInvAlias: 'i' });
  const [[payAgg]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' AND p.method <> 'insurance' AND p.payment_type <> 'insurance' THEN p.amount ELSE 0 END), 0) AS patient_collections,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' AND (p.method = 'insurance' OR p.payment_type = 'insurance') THEN p.amount ELSE 0 END), 0) AS insurer_collections,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN p.amount ELSE 0 END), 0) AS refunds_total,
       COALESCE(SUM(CASE WHEN p.status = 'reversed' THEN p.amount ELSE 0 END), 0) AS reversals_total,
       SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN 1 ELSE 0 END) AS refunds_count,
       SUM(CASE WHEN p.status = 'reversed' THEN 1 ELSE 0 END) AS reversals_count,
       SUM(CASE WHEN p.status = 'recorded' AND p.approval_status = 'pending_approval' THEN 1 ELSE 0 END) AS pending_approval_count,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND p.approval_status = 'pending_approval' THEN p.amount ELSE 0 END), 0) AS pending_approval_amount,
       SUM(CASE WHEN p.approval_status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count,
       COALESCE(SUM(CASE WHEN p.approval_status = 'rejected' THEN p.amount ELSE 0 END), 0) AS rejected_amount,
       COALESCE(SUM(CASE WHEN p.approval_status = 'rejected' AND p.cash_resolution_status IN ('held_in_drawer', 'under_investigation') THEN p.amount ELSE 0 END), 0) AS rejected_cash_held_amount,
       COALESCE(SUM(CASE WHEN p.approval_status = 'rejected' AND p.cash_resolution_status = 'returned_to_patient' THEN p.amount ELSE 0 END), 0) AS rejected_cash_returned_amount
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE 1=1
     ${payFilter.sql}`,
    payFilter.params
  );

  // Today / Week / Month KPIs (Africa/Kigali basis, facility-scoped, approved net collections)
  const facOnly = buildFacilityCondition('i', facId, effFacilityIds);
  const facOnlySql = facOnly.sql ? ` AND ${facOnly.sql}` : '';
  const [[periodKpisRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN p.paid_at >= CONCAT(?, ' 00:00:00') AND p.paid_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS today_collections,
       COALESCE(SUM(CASE WHEN p.paid_at >= CONCAT(?, ' 00:00:00') AND p.paid_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS week_collections,
       COALESCE(SUM(CASE WHEN p.paid_at >= CONCAT(?, ' 00:00:00') AND p.paid_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS month_collections
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.approval_status, 'approved') = 'approved'
       AND p.paid_at >= CONCAT(LEAST(?, ?), ' 00:00:00')
       AND p.paid_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)
       ${facOnlySql}`,
    [
      kigaliBounds.today, kigaliBounds.today,
      kigaliBounds.weekStart, kigaliBounds.today,
      kigaliBounds.monthStart, kigaliBounds.today,
      kigaliBounds.weekStart, kigaliBounds.monthStart, kigaliBounds.today,
      ...facOnly.params,
    ]
  );

  const patientCollectionsCents = toCents(payAgg?.patient_collections || 0);
  const insurerCollectionsCents = toCents(payAgg?.insurer_collections || 0);
  const refundsTotalCents = toCents(payAgg?.refunds_total || 0);
  const reversalsTotalCents = toCents(payAgg?.reversals_total || 0);
  const netCollectionsCents = patientCollectionsCents + insurerCollectionsCents - refundsTotalCents;

  // As-of outstanding balances per invoice (strictly separating patient vs approved collectible insurer share)
  const [[outRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(GREATEST(0, i.patient_amount - COALESCE(pp.pat_paid, 0))), 0) AS outstanding_patient_balances
     FROM invoices i
     LEFT JOIN (
       SELECT invoice_id,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved' AND method <> 'insurance' AND payment_type <> 'insurance'
                THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS pat_paid
       FROM payments
       WHERE status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'
       GROUP BY invoice_id
     ) pp ON pp.invoice_id = i.id
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
     ${facOnlySql}`,
    facOnly.params
  );

  const [[insOutRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(GREATEST(0, COALESCE(ic.approved_amount, 0) - COALESCE(ic.paid_amount, 0))), 0) AS outstanding_insurer_receivables
     FROM insurance_claims ic
     JOIN invoices i ON i.id = ic.invoice_id
     WHERE ic.status IN ('approved', 'partially_approved', 'partially_settled')
     ${facOnlySql}`,
    facOnly.params
  );

  // Payment method breakdown (approved recorded inflows)
  const [methodRows] = await pool.execute(
    `SELECT p.method,
            COUNT(*) AS transaction_count,
            COALESCE(SUM(p.amount), 0) AS total_amount
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.approval_status, 'approved') = 'approved'
       AND COALESCE(p.payment_direction, 'inflow') = 'inflow'
       ${payFilter.sql}
     GROUP BY p.method
     ORDER BY total_amount DESC`,
    payFilter.params
  );

  // Daily, weekly, and monthly collection trends (net of recorded refund outflows)
  const [dailyRows] = await pool.execute(
    `SELECT DATE_FORMAT(p.paid_at, '%Y-%m-%d') AS period_key,
            COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected,
            COUNT(*) AS transaction_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.approval_status, 'approved') = 'approved'
       ${payFilter.sql}
     GROUP BY DATE_FORMAT(p.paid_at, '%Y-%m-%d')
     ORDER BY period_key ASC`,
    payFilter.params
  );

  const [weeklyRows] = await pool.execute(
    `SELECT DATE_FORMAT(DATE_SUB(DATE(p.paid_at), INTERVAL WEEKDAY(p.paid_at) DAY), '%Y-%m-%d') AS week_start,
            COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected,
            COUNT(*) AS transaction_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.approval_status, 'approved') = 'approved'
       ${payFilter.sql}
     GROUP BY DATE_FORMAT(DATE_SUB(DATE(p.paid_at), INTERVAL WEEKDAY(p.paid_at) DAY), '%Y-%m-%d')
     ORDER BY week_start ASC`,
    payFilter.params
  );

  const [monthlyRows] = await pool.execute(
    `SELECT DATE_FORMAT(p.paid_at, '%Y-%m') AS month_key,
            COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected,
            COUNT(*) AS transaction_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.approval_status, 'approved') = 'approved'
       ${payFilter.sql}
     GROUP BY DATE_FORMAT(p.paid_at, '%Y-%m')
     ORDER BY month_key ASC`,
    payFilter.params
  );

  // Collections by Department & Service Category using approved payments.paid_at in period
  const [periodPayRows] = await pool.execute(
    `SELECT p.id AS payment_id, p.invoice_id, p.amount, COALESCE(p.payment_direction, 'inflow') AS payment_direction
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.approval_status, 'approved') = 'approved'
       ${payFilter.sql}`,
    payFilter.params
  );

  const byDeptMap = new Map();
  const byCategoryMap = new Map();
  const addDeptCat = (deptName, catName, billedCents, collectedCents) => {
    const dKey = deptName || 'Unassigned / General';
    const dEntry = byDeptMap.get(dKey) || { department_name: dKey, billed_cents: 0, collected_cents: 0 };
    dEntry.billed_cents += billedCents;
    dEntry.collected_cents += collectedCents;
    byDeptMap.set(dKey, dEntry);

    const cKey = catName || 'service';
    const cEntry = byCategoryMap.get(cKey) || { service_category: cKey, billed_cents: 0, collected_cents: 0 };
    cEntry.billed_cents += billedCents;
    cEntry.collected_cents += collectedCents;
    byCategoryMap.set(cKey, cEntry);
  };

  // Billed amounts from active period invoices
  const [billedLineRows] = await pool.execute(
    `SELECT ii.item_type, ii.line_total, COALESCE(d.name, 'Unassigned / General') AS department_name
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     LEFT JOIN departments d ON d.id = ii.department_id
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
       ${invFilter.sql}`,
    invFilter.params
  );
  for (const bl of billedLineRows) {
    addDeptCat(bl.department_name, bl.item_type, toCents(bl.line_total || 0), 0);
  }

  // Collected amounts attributed strictly from approved payments in period (paid_at)
  if (periodPayRows.length > 0) {
    const payIds = periodPayRows.map((p) => Number(p.payment_id));
    const invIds = [...new Set(periodPayRows.map((p) => Number(p.invoice_id)))];
    const [allocRows] = await pool.execute(
      `SELECT payment_id, invoice_item_id, allocated_amount
       FROM invoice_item_payment_allocations
       WHERE status = 'active' AND payment_id IN (${payIds.map(() => '?').join(', ')})`,
      payIds
    );
    const [invItemRows] = await pool.execute(
      `SELECT ii.id AS invoice_item_id, ii.invoice_id, ii.item_type, ii.line_total,
              COALESCE(d.name, 'Unassigned / General') AS department_name
       FROM invoice_items ii
       LEFT JOIN departments d ON d.id = ii.department_id
       WHERE ii.invoice_id IN (${invIds.map(() => '?').join(', ')})`,
      invIds
    );

    const itemsByInv = new Map();
    const itemById = new Map();
    for (const ii of invItemRows) {
      const iid = Number(ii.invoice_id);
      if (!itemsByInv.has(iid)) itemsByInv.set(iid, []);
      itemsByInv.get(iid).push(ii);
      itemById.set(Number(ii.invoice_item_id), ii);
    }

    const allocsByPay = new Map();
    for (const al of allocRows) {
      const pid = Number(al.payment_id);
      if (!allocsByPay.has(pid)) allocsByPay.set(pid, []);
      allocsByPay.get(pid).push(al);
    }

    for (const p of periodPayRows) {
      const sign = p.payment_direction === 'outflow' ? -1 : 1;
      const netPayCents = sign * toCents(p.amount || 0);
      const pAllocs = allocsByPay.get(Number(p.payment_id)) || [];
      const invItems = itemsByInv.get(Number(p.invoice_id)) || [];

      if (pAllocs.length > 0 && sign > 0) {
        let allocatedSumCents = 0;
        for (const al of pAllocs) {
          const alCents = toCents(al.allocated_amount || 0);
          allocatedSumCents += alCents;
          const ii = itemById.get(Number(al.invoice_item_id));
          if (ii) {
            addDeptCat(ii.department_name, ii.item_type, 0, alCents);
          }
        }
        const residualCents = netPayCents - allocatedSumCents;
        if (residualCents !== 0 && invItems.length > 0) {
          const totalLineCents = invItems.reduce((s, x) => s + toCents(x.line_total || 0), 0);
          let assigned = 0;
          invItems.forEach((ii, idx) => {
            const share = idx === invItems.length - 1
              ? residualCents - assigned
              : (totalLineCents > 0 ? Math.round((residualCents * toCents(ii.line_total || 0)) / totalLineCents) : Math.round(residualCents / invItems.length));
            assigned += share;
            addDeptCat(ii.department_name, ii.item_type, 0, share);
          });
        }
      } else if (invItems.length > 0) {
        const totalLineCents = invItems.reduce((s, x) => s + toCents(x.line_total || 0), 0);
        let assigned = 0;
        invItems.forEach((ii, idx) => {
          const share = idx === invItems.length - 1
            ? netPayCents - assigned
            : (totalLineCents > 0 ? Math.round((netPayCents * toCents(ii.line_total || 0)) / totalLineCents) : Math.round(netPayCents / invItems.length));
          assigned += share;
          addDeptCat(ii.department_name, ii.item_type, 0, share);
        });
      } else {
        addDeptCat('Unassigned / General', 'service', 0, netPayCents);
      }
    }
  }

  const collectionsByDepartment = [...byDeptMap.values()]
    .map((d) => ({
      department_name: d.department_name,
      billed_amount: Number(fromCents(d.billed_cents)),
      collected_amount: Number(fromCents(d.collected_cents)),
    }))
    .sort((a, b) => b.collected_amount - a.collected_amount);

  const collectionsByCategory = [...byCategoryMap.values()]
    .map((c) => ({
      service_category: c.service_category,
      billed_amount: Number(fromCents(c.billed_cents)),
      collected_amount: Number(fromCents(c.collected_cents)),
    }))
    .sort((a, b) => b.collected_amount - a.collected_amount);

  // Collections by Cashier in period
  const [cashierRows] = await pool.execute(
    `SELECT p.received_by AS cashier_id, u.full_name AS cashier_name,
            SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' THEN 1 ELSE 0 END) AS transaction_count,
            COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' THEN p.amount ELSE 0 END), 0) AS approved_collections,
            COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN p.amount ELSE 0 END), 0) AS refunds_total,
            COALESCE(SUM(CASE WHEN p.status = 'recorded' AND p.approval_status = 'pending_approval' THEN p.amount ELSE 0 END), 0) AS pending_approval_amount,
            COALESCE(SUM(CASE WHEN p.approval_status = 'rejected' THEN p.amount ELSE 0 END), 0) AS rejected_amount
     FROM payments p
     JOIN users u ON u.id = p.received_by
     JOIN invoices i ON i.id = p.invoice_id
     WHERE 1=1 ${payFilter.sql}
     GROUP BY p.received_by, u.full_name
     ORDER BY approved_collections DESC`,
    payFilter.params
  );

  // Unbilled events (consistent date + facility filters)
  const unbilledFilter = buildDateAndFacilityFilter('be', 'created_at', { ...range, facilityId: facId, facilityIds: effFacilityIds });
  const [[unbilledRow]] = await pool.execute(
    `SELECT COUNT(*) AS event_count, COALESCE(SUM(be.gross_amount), 0) AS gross_amount
     FROM billing_events be
     WHERE be.status IN ('pending_tariff', 'pending_invoice')
     ${unbilledFilter.sql}`,
    unbilledFilter.params
  );

  // Pending emergencies (consistent date + facility filters)
  const emergencyList = await paymentGateService.listEmergencyExceptionFollowups();
  const pendingEmergencies = emergencyList.filter((e) => {
    if (['reconciled', 'settled', 'waived'].includes(e.followup_status)) return false;
    if (Array.isArray(effFacilityIds)) {
      if (!e.facility_id || !effFacilityIds.includes(Number(e.facility_id))) return false;
    }
    const dtStr = e.emergency_authorized_at || e.created_at ? String(e.emergency_authorized_at || e.created_at).slice(0, 10) : null;
    if (range.from && dtStr && dtStr < range.from) return false;
    if (range.to && dtStr && dtStr > range.to) return false;
    return true;
  });

  let glRecon = null;
  try {
    glRecon = await accountingService.getGlOperationalReconciliation({ facilityId: facId, facilityIds: effFacilityIds });
  } catch {
    glRecon = null;
  }

  const [facilities] = await pool.execute(`SELECT id, code, name FROM facilities WHERE is_active = 1 ORDER BY name ASC`);

  return {
    reporting_period: {
      from: range.from || 'All time',
      to: range.to || kigaliBounds.today,
      as_of_date: kigaliBounds.today,
      timezone: 'Africa/Kigali',
    },
    currency: 'RWF',
    calculation_basis:
      'Invoicing sums active non-cancelled/non-draft invoices; collections sum approved recorded inflows by paid_at net of approved refund outflows (pending, rejected, and reversed excluded); service/department collections attribute approved payments by paid_at.',
    facility_id: facId,
    facilities,
    kpis: {
      today_collections: Number(fromCents(toCents(periodKpisRow?.today_collections || 0))),
      week_collections: Number(fromCents(toCents(periodKpisRow?.week_collections || 0))),
      month_collections: Number(fromCents(toCents(periodKpisRow?.month_collections || 0))),
      invoice_count: Number(invRow?.invoice_count || 0),
      total_invoiced: Number(fromCents(toCents(invRow?.total_invoiced || 0))),
      patient_responsibility: Number(fromCents(toCents(invRow?.patient_responsibility || 0))),
      insurer_responsibility: Number(fromCents(toCents(invRow?.insurer_responsibility || 0))),
      patient_collections: Number(fromCents(patientCollectionsCents)),
      insurer_collections: Number(fromCents(insurerCollectionsCents)),
      total_collections: Number(fromCents(netCollectionsCents)),
      refunds_total: Number(fromCents(refundsTotalCents)),
      refunds_count: Number(payAgg?.refunds_count || 0),
      reversals_total: Number(fromCents(reversalsTotalCents)),
      reversals_count: Number(payAgg?.reversals_count || 0),
      pending_approval_count: Number(payAgg?.pending_approval_count || 0),
      pending_approval_amount: Number(fromCents(toCents(payAgg?.pending_approval_amount || 0))),
      rejected_count: Number(payAgg?.rejected_count || 0),
      rejected_amount: Number(fromCents(toCents(payAgg?.rejected_amount || 0))),
      rejected_cash_held_amount: Number(fromCents(toCents(payAgg?.rejected_cash_held_amount || 0))),
      rejected_cash_returned_amount: Number(fromCents(toCents(payAgg?.rejected_cash_returned_amount || 0))),
      outstanding_patient_balances: Number(fromCents(toCents(outRow?.outstanding_patient_balances || 0))),
      outstanding_insurer_receivables: Number(fromCents(toCents(insOutRow?.outstanding_insurer_receivables || 0))),
      unbilled_events_count: Number(unbilledRow?.event_count || 0),
      unbilled_events_amount: Number(fromCents(toCents(unbilledRow?.gross_amount || 0))),
      pending_emergency_followups_count: pendingEmergencies.length,
      pending_emergency_followups_amount: Number(
        pendingEmergencies.reduce((s, e) => s + Number(e.total_outstanding_amount ?? (Number(e.unbilled_events_amount || 0) + Number(e.unpaid_invoice_patient_balance || 0))), 0).toFixed(2)
      ),
    },
    payment_method_breakdown: methodRows.map((m) => ({
      method: m.method,
      transaction_count: Number(m.transaction_count || 0),
      total_amount: Number(fromCents(toCents(m.total_amount || 0))),
    })),
    trends: {
      daily: dailyRows.map((r) => ({ period: r.period_key, net_collected: Number(r.net_collected || 0), transaction_count: Number(r.transaction_count || 0) })),
      weekly: weeklyRows.map((r) => ({ period: r.week_start, net_collected: Number(r.net_collected || 0), transaction_count: Number(r.transaction_count || 0) })),
      monthly: monthlyRows.map((r) => ({ period: r.month_key, net_collected: Number(r.net_collected || 0), transaction_count: Number(r.transaction_count || 0) })),
    },
    collections_by_department: collectionsByDepartment,
    collections_by_service_category: collectionsByCategory,
    collections_by_cashier: cashierRows.map((c) => {
      const appCents = toCents(c.approved_collections || 0);
      const refCents = toCents(c.refunds_total || 0);
      return {
        cashier_id: Number(c.cashier_id),
        cashier_name: c.cashier_name,
        transaction_count: Number(c.transaction_count || 0),
        approved_collections: Number(fromCents(appCents)),
        refunds_total: Number(fromCents(refCents)),
        net_collected: Number(fromCents(appCents - refCents)),
        pending_approval_amount: Number(fromCents(toCents(c.pending_approval_amount || 0))),
        rejected_amount: Number(fromCents(toCents(c.rejected_amount || 0))),
      };
    }),
    reconciliation_status: glRecon,
  };
}

async function getPatientOutstandingBalances({ from = null, to = null, facilityId = null, facilityIds = null, agingBucket = null, status = null, page = 1, limit = 50 } = {}) {
  const range = normalizeDateRange(from, to);
  const facId = facilityId ? Number(facilityId) : null;
  const effFacilityIds = Array.isArray(facilityIds) ? facilityIds.map(Number) : (facId ? [facId] : null);
  const kigaliToday = getKigaliTodayDate();
  const pag = normalizePagination(page, limit, 250);

  const invFilter = buildDateAndFacilityFilter('i', 'created_at', { ...range, facilityId: facId, facilityIds: effFacilityIds });
  const statusCond = status ? ' AND i.status = ?' : '';
  const baseParams = [kigaliToday, ...invFilter.params, ...(status ? [status] : [])];

  // 1. Full-dataset query for exact totals, aging, and patient-level aggregation (NO LIMIT 250)
  const [allRows] = await pool.execute(
    `SELECT i.id AS invoice_id, i.invoice_no, i.visit_id, v.visit_no, i.patient_id, p.patient_no, p.full_name AS patient_name,
            i.total_amount, i.patient_amount, i.insurance_amount, i.status, i.due_date, i.issued_at, i.created_at,
            COALESCE(pp.pat_paid, 0) AS amount_paid,
            COALESCE(al.alloc_paid, 0) AS allocated_line_paid,
            GREATEST(0, DATEDIFF(?, COALESCE(i.due_date, DATE(i.issued_at), DATE(i.created_at)))) AS days_past_due
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     LEFT JOIN (
       SELECT invoice_id,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved' AND method <> 'insurance' AND payment_type <> 'insurance'
                THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS pat_paid
       FROM payments
       WHERE status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'
       GROUP BY invoice_id
     ) pp ON pp.invoice_id = i.id
     LEFT JOIN (
       SELECT invoice_id, COALESCE(SUM(allocated_amount), 0) AS alloc_paid
       FROM invoice_item_payment_allocations
       WHERE status = 'active'
       GROUP BY invoice_id
     ) al ON al.invoice_id = i.id
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
       ${invFilter.sql}
       ${statusCond}
     HAVING (i.patient_amount - amount_paid) > 0
     ORDER BY days_past_due DESC, i.id DESC`,
    baseParams
  );

  const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0 };
  const patientMap = new Map();
  const filteredItems = [];

  for (const r of allRows) {
    const patRespCents = toCents(r.patient_amount || 0);
    const paidCents = Math.max(0, toCents(r.amount_paid || 0));
    const remCents = Math.max(0, patRespCents - paidCents);
    if (remCents <= 0) continue;

    const days = Number(r.days_past_due || 0);
    const bucket = computeAgingBucket(days);
    addToBucketCents(buckets, bucket, remCents);

    const pid = Number(r.patient_id);
    const pAgg = patientMap.get(pid) || {
      patient_id: pid,
      patient_no: r.patient_no,
      patient_name: r.patient_name,
      invoice_count: 0,
      patient_responsibility_cents: 0,
      amount_paid_cents: 0,
      remaining_balance_cents: 0,
      max_days_past_due: 0,
    };
    pAgg.invoice_count += 1;
    pAgg.patient_responsibility_cents += patRespCents;
    pAgg.amount_paid_cents += paidCents;
    pAgg.remaining_balance_cents += remCents;
    pAgg.max_days_past_due = Math.max(pAgg.max_days_past_due, days);
    patientMap.set(pid, pAgg);

    if (agingBucket && agingBucket !== bucket) continue;

    filteredItems.push({
      invoice_id: Number(r.invoice_id),
      invoice_no: r.invoice_no,
      visit_id: r.visit_id ? Number(r.visit_id) : null,
      visit_no: r.visit_no || null,
      patient_id: pid,
      patient_no: r.patient_no,
      patient_name: r.patient_name,
      original_invoice_amount: Number(fromCents(toCents(r.total_amount || 0))),
      patient_responsibility: Number(fromCents(patRespCents)),
      insurer_responsibility: Number(fromCents(toCents(r.insurance_amount || 0))),
      amount_paid: Number(fromCents(paidCents)),
      allocated_line_paid: Number(fromCents(toCents(r.allocated_line_paid || 0))),
      remaining_patient_balance: Number(fromCents(remCents)),
      due_date: r.due_date || null,
      days_past_due: days,
      aging_bucket: bucket,
      payment_status: r.status,
    });
  }

  const totalItems = filteredItems.length;
  const pagedItems = filteredItems.slice(pag.offset, pag.offset + pag.limit);

  // 2. Approved payment arrangements (limits, utilized, remaining)
  const facOnly = buildFacilityCondition('COALESCE(i.facility_id, v.facility_id)', facId, effFacilityIds);
  const arrFacSql = Array.isArray(effFacilityIds)
    ? (effFacilityIds.length === 0 ? ' AND 1=0' : ` AND COALESCE(i.facility_id, v.facility_id) IN (${effFacilityIds.map(() => '?').join(', ')})`)
    : '';
  const arrParams = Array.isArray(effFacilityIds) ? effFacilityIds : [];
  const [arrRows] = await pool.execute(
    `SELECT hpa.id, hpa.arrangement_no, hpa.patient_id, p.patient_no, p.full_name AS patient_name,
            hpa.arrangement_type, hpa.scope_type, hpa.max_arrangement_amount, hpa.utilized_amount,
            GREATEST(0, hpa.max_arrangement_amount - hpa.utilized_amount) AS remaining_amount,
            hpa.status, hpa.valid_until
     FROM hospital_payment_arrangements hpa
     JOIN patients p ON p.id = hpa.patient_id
     LEFT JOIN invoices i ON i.id = hpa.invoice_id
     LEFT JOIN visits v ON v.id = hpa.visit_id
     WHERE hpa.status = 'approved'
       ${arrFacSql}
     ORDER BY hpa.id DESC`,
    arrParams
  );

  // 3. Active unallocated deposits & advances
  const depFacSql = Array.isArray(effFacilityIds)
    ? (effFacilityIds.length === 0 ? ' AND 1=0' : ` AND COALESCE(v.facility_id, a.facility_id) IN (${effFacilityIds.map(() => '?').join(', ')})`)
    : '';
  const [[depAgg]] = await pool.execute(
    `SELECT COUNT(*) AS deposit_count,
            COALESCE(SUM(pd.amount), 0) AS total_deposited,
            COALESCE(SUM(pd.allocated_amount), 0) AS total_allocated,
            COALESCE(SUM(pd.refunded_amount), 0) AS total_refunded,
            COALESCE(SUM(GREATEST(0, pd.amount - pd.allocated_amount - pd.refunded_amount)), 0) AS total_unallocated_balance
     FROM patient_deposits pd
     LEFT JOIN visits v ON v.id = pd.visit_id
     LEFT JOIN admissions a ON a.id = pd.admission_id
     WHERE pd.status = 'active'
       AND COALESCE(pd.approval_status, 'approved') = 'approved'
       ${depFacSql}`,
    arrParams
  );

  // 4. Pending patient payment approvals
  const payFacFilter = buildDateAndFacilityFilter('p', 'paid_at', { ...range, facilityId: facId, facilityIds: effFacilityIds, joinInvAlias: 'i' });
  const [[pendingPayRow]] = await pool.execute(
    `SELECT COUNT(*) AS pending_count, COALESCE(SUM(p.amount), 0) AS pending_amount
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND p.approval_status = 'pending_approval'
       AND p.method <> 'insurance'
       AND p.payment_type <> 'insurance'
       ${payFacFilter.sql}`,
    payFacFilter.params
  );

  const totalRemCents = buckets.current + buckets.d1_30 + buckets.d31_60 + buckets.d61_90 + buckets.over_90;
  const totalRemAmount = Number(fromCents(totalRemCents));

  const coaMap = await getTrialBalanceControlMap(facId, effFacilityIds);
  const gl1100 = toCents(coaMap['1100']?.net_balance || 0);
  const gl1100Balance = Number(fromCents(gl1100));

  const arrLimitCents = arrRows.reduce((s, a) => s + toCents(a.max_arrangement_amount || 0), 0);
  const arrUtilizedCents = arrRows.reduce((s, a) => s + toCents(a.utilized_amount || 0), 0);
  const arrRemainingCents = arrRows.reduce((s, a) => s + toCents(a.remaining_amount || 0), 0);

  return {
    reporting_period: { from: range.from || 'All time', to: range.to || kigaliToday, as_of_date: kigaliToday, timezone: 'Africa/Kigali' },
    currency: 'RWF',
    summary: {
      invoice_count: allRows.length,
      patient_count: patientMap.size,
      total_remaining_patient_balance: totalRemAmount,
      pending_approval_count: Number(pendingPayRow?.pending_count || 0),
      pending_approval_amount: Number(fromCents(toCents(pendingPayRow?.pending_amount || 0))),
      buckets: {
        current: Number(fromCents(buckets.current)),
        d1_30: Number(fromCents(buckets.d1_30)),
        d31_60: Number(fromCents(buckets.d31_60)),
        d61_90: Number(fromCents(buckets.d61_90)),
        over_90: Number(fromCents(buckets.over_90)),
      },
      arrangements_summary: {
        arrangement_count: arrRows.length,
        total_approved_limit: Number(fromCents(arrLimitCents)),
        total_utilized_amount: Number(fromCents(arrUtilizedCents)),
        total_remaining_balance: Number(fromCents(arrRemainingCents)),
      },
      deposits_summary: {
        deposit_count: Number(depAgg?.deposit_count || 0),
        total_deposited: Number(fromCents(toCents(depAgg?.total_deposited || 0))),
        total_allocated: Number(fromCents(toCents(depAgg?.total_allocated || 0))),
        total_refunded: Number(fromCents(toCents(depAgg?.total_refunded || 0))),
        total_unallocated_balance: Number(fromCents(toCents(depAgg?.total_unallocated_balance || 0))),
      },
      gl_reconciliation: {
        account_code: '1100',
        account_name: 'Patient Accounts Receivable',
        gl_balance: gl1100Balance,
        subledger_balance: totalRemAmount,
        variance: Number(fromCents(gl1100 - totalRemCents)),
        is_reconciled: gl1100 === totalRemCents,
      },
    },
    pagination: {
      page: pag.page,
      limit: pag.limit,
      total: totalItems,
      total_pages: Math.max(1, Math.ceil(totalItems / pag.limit)),
    },
    patient_balances: [...patientMap.values()]
      .map((p) => ({
        patient_id: p.patient_id,
        patient_no: p.patient_no,
        patient_name: p.patient_name,
        invoice_count: p.invoice_count,
        patient_responsibility: Number(fromCents(p.patient_responsibility_cents)),
        amount_paid: Number(fromCents(p.amount_paid_cents)),
        remaining_balance: Number(fromCents(p.remaining_balance_cents)),
        max_days_past_due: p.max_days_past_due,
      }))
      .sort((a, b) => b.remaining_balance - a.remaining_balance),
    arrangements: arrRows.map((a) => ({
      id: Number(a.id),
      arrangement_no: a.arrangement_no,
      patient_id: Number(a.patient_id),
      patient_no: a.patient_no,
      patient_name: a.patient_name,
      arrangement_type: a.arrangement_type,
      scope_type: a.scope_type,
      max_arrangement_amount: Number(fromCents(toCents(a.max_arrangement_amount || 0))),
      utilized_amount: Number(fromCents(toCents(a.utilized_amount || 0))),
      remaining_balance: Number(fromCents(toCents(a.remaining_amount || 0))),
      valid_until: a.valid_until || null,
    })),
    items: pagedItems,
  };
}

async function getInsuranceReceivables({ from = null, to = null, insurerId = null, status = null, facilityId = null, facilityIds = null, canViewPatientIdentity = true, page = 1, limit = 50 } = {}) {
  const range = normalizeDateRange(from, to);
  const facId = facilityId ? Number(facilityId) : null;
  const effFacilityIds = Array.isArray(facilityIds) ? facilityIds.map(Number) : (facId ? [facId] : null);
  const kigaliToday = getKigaliTodayDate();
  const pag = normalizePagination(page, limit, 250);

  const conds = [];
  const params = [kigaliToday];
  if (range.from) {
    conds.push(`COALESCE(ic.submitted_at, ic.created_at) >= CONCAT(?, ' 00:00:00')`);
    params.push(range.from);
  }
  if (range.to) {
    conds.push(`COALESCE(ic.submitted_at, ic.created_at) < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)`);
    params.push(range.to);
  }
  if (insurerId) {
    conds.push('ic.insurer_id = ?');
    params.push(Number(insurerId));
  }
  if (status) {
    conds.push('ic.status = ?');
    params.push(status);
  }
  if (Array.isArray(effFacilityIds)) {
    if (effFacilityIds.length === 0) {
      conds.push('1=0');
    } else {
      conds.push(`i.facility_id IN (${effFacilityIds.map(() => '?').join(', ')})`);
      params.push(...effFacilityIds);
    }
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  // Full-dataset query (NO LIMIT 250) so summary, provider breakdown, status breakdown, and aging are exact
  const [rows] = await pool.execute(
    `SELECT ic.id AS claim_id, ic.claim_no, ic.insurer_id, ins.name AS insurer_name,
            ic.invoice_id, i.invoice_no, i.visit_id, v.visit_no, i.patient_id, p.patient_no, p.full_name AS patient_name,
            ic.claimed_amount, ic.approved_amount, ic.paid_amount, ic.status AS claim_status,
            ic.submitted_at, ic.reviewed_at, ic.created_at, ic.decision_reason,
            GREATEST(0, DATEDIFF(?, DATE(COALESCE(ic.submitted_at, ic.created_at)))) AS age_days,
            (SELECT MAX(pay.paid_at) FROM payments pay WHERE pay.claim_id = ic.id AND pay.status = 'recorded' AND COALESCE(pay.approval_status, 'approved') = 'approved') AS last_settlement_at
     FROM insurance_claims ic
     JOIN insurers ins ON ins.id = ic.insurer_id
     JOIN invoices i ON i.id = ic.invoice_id
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     ${whereSql}
     ORDER BY ic.id DESC`,
    params
  );

  const [insurers] = await pool.execute(`SELECT id, name FROM insurers WHERE is_active = 1 ORDER BY name ASC`);

  let totalSubmittedCents = 0;
  let totalApprovedCents = 0;
  let totalPendingReviewCents = 0;
  let totalRejectedCents = 0;
  let totalReceivedCents = 0;
  let totalRemainingCents = 0;
  const agingBuckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0 };
  const providerMap = new Map();
  const statusMap = new Map();

  const allItems = rows.map((r) => {
    const subCents = toCents(r.claimed_amount || 0);
    const appCents = toCents(r.approved_amount || 0);
    const recCents = toCents(r.paid_amount || 0);
    const st = r.claim_status;

    const rejCents =
      st === 'rejected'
        ? subCents
        : st === 'partially_approved'
          ? Math.max(0, subCents - appCents)
          : 0;

    // CRITICAL ACCOUNTING RULE: Only approved/partially_approved/partially_settled/settled claims
    // are treated as approved collectible insurer receivables. Draft/submitted/under_review are NOT.
    const isCollectible = COLLECTIBLE_CLAIM_STATUSES.has(st);
    const isPendingReview = PENDING_CLAIM_STATUSES.has(st);
    const pendingRevCents = isPendingReview ? subCents : 0;
    const expectedCollectibleCents = isCollectible ? appCents : 0;
    const remCents = Math.max(0, expectedCollectibleCents - recCents);

    totalSubmittedCents += subCents;
    if (isCollectible) totalApprovedCents += appCents;
    totalPendingReviewCents += pendingRevCents;
    totalRejectedCents += rejCents;
    totalReceivedCents += recCents;
    totalRemainingCents += remCents;

    if (remCents > 0) {
      addToBucketCents(agingBuckets, computeAgingBucket(Number(r.age_days || 0)), remCents);
    }

    const pKey = Number(r.insurer_id);
    const pAgg = providerMap.get(pKey) || {
      insurer_id: pKey,
      insurer_name: r.insurer_name,
      claim_count: 0,
      submitted_cents: 0,
      approved_cents: 0,
      pending_review_cents: 0,
      rejected_cents: 0,
      received_cents: 0,
      remaining_cents: 0,
    };
    pAgg.claim_count += 1;
    pAgg.submitted_cents += subCents;
    if (isCollectible) pAgg.approved_cents += appCents;
    pAgg.pending_review_cents += pendingRevCents;
    pAgg.rejected_cents += rejCents;
    pAgg.received_cents += recCents;
    pAgg.remaining_cents += remCents;
    providerMap.set(pKey, pAgg);

    const sAgg = statusMap.get(st) || {
      status: st,
      claim_count: 0,
      submitted_cents: 0,
      approved_cents: 0,
      received_cents: 0,
      remaining_cents: 0,
    };
    sAgg.claim_count += 1;
    sAgg.submitted_cents += subCents;
    if (isCollectible) sAgg.approved_cents += appCents;
    sAgg.received_cents += recCents;
    sAgg.remaining_cents += remCents;
    statusMap.set(st, sAgg);

    return {
      claim_id: Number(r.claim_id),
      claim_no: r.claim_no,
      insurer_id: Number(r.insurer_id),
      insurer_name: r.insurer_name,
      invoice_id: Number(r.invoice_id),
      invoice_no: r.invoice_no,
      visit_id: r.visit_id ? Number(r.visit_id) : null,
      visit_no: r.visit_no || null,
      patient_id: canViewPatientIdentity ? Number(r.patient_id) : null,
      patient_no: canViewPatientIdentity ? r.patient_no : 'Restricted',
      patient_name: canViewPatientIdentity ? r.patient_name : 'Restricted',
      submitted_amount: Number(fromCents(subCents)),
      approved_amount: Number(fromCents(isCollectible ? appCents : 0)),
      pending_review_amount: Number(fromCents(pendingRevCents)),
      rejected_amount: Number(fromCents(rejCents)),
      amount_received: Number(fromCents(recCents)),
      remaining_insurer_balance: Number(fromCents(remCents)),
      age_days: Number(r.age_days || 0),
      submitted_at: r.submitted_at,
      settled_at: r.last_settlement_at || (st === 'settled' ? r.reviewed_at : null),
      claim_status: st,
      decision_reason: r.decision_reason || null,
    };
  });

  // Claim-to-invoice reconciliation (facility-scoped)
  const invFac = buildFacilityCondition('i', facId, effFacilityIds);
  const [[invInsRow]] = await pool.execute(
    `SELECT COALESCE(SUM(i.insurance_amount), 0) AS total_invoice_insurance_share
     FROM invoices i
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
       ${invFac.sql ? `AND ${invFac.sql}` : ''}`,
    invFac.params
  );
  const invInsuranceCents = toCents(invInsRow?.total_invoice_insurance_share || 0);

  const coaMap = await getTrialBalanceControlMap(facId, effFacilityIds);
  const gl1120 = toCents(coaMap['1120']?.net_balance || 0);
  const remainingReceivableAmount = Number(fromCents(totalRemainingCents));
  const pagedItems = allItems.slice(pag.offset, pag.offset + pag.limit);

  return {
    reporting_period: { from: range.from || 'All time', to: range.to || kigaliToday, as_of_date: kigaliToday, timezone: 'Africa/Kigali' },
    currency: 'RWF',
    note: 'Draft, submitted, and under-review claims are excluded from approved collectible receivables; rejected claims remain separate and never convert into patient debt.',
    summary: {
      claim_count: allItems.length,
      total_submitted: Number(fromCents(totalSubmittedCents)),
      total_approved: Number(fromCents(totalApprovedCents)),
      total_pending_review: Number(fromCents(totalPendingReviewCents)),
      total_rejected: Number(fromCents(totalRejectedCents)),
      total_received: Number(fromCents(totalReceivedCents)),
      total_remaining_receivable: remainingReceivableAmount,
      claim_aging: {
        current: Number(fromCents(agingBuckets.current)),
        d1_30: Number(fromCents(agingBuckets.d1_30)),
        d31_60: Number(fromCents(agingBuckets.d31_60)),
        d61_90: Number(fromCents(agingBuckets.d61_90)),
        over_90: Number(fromCents(agingBuckets.over_90)),
      },
      claim_to_invoice_reconciliation: {
        invoice_insurance_billed: Number(fromCents(invInsuranceCents)),
        claims_submitted_total: Number(fromCents(totalSubmittedCents)),
        claims_approved_total: Number(fromCents(totalApprovedCents)),
        claims_received_total: Number(fromCents(totalReceivedCents)),
        unclaimed_insurance_billed: Number(fromCents(Math.max(0, invInsuranceCents - totalSubmittedCents))),
      },
      gl_reconciliation: {
        account_code: '1120',
        account_name: 'Insurance Accounts Receivable',
        gl_balance: Number(fromCents(gl1120)),
        subledger_balance: remainingReceivableAmount,
        variance: Number(fromCents(gl1120 - totalRemainingCents)),
        is_reconciled: gl1120 === totalRemainingCents,
      },
    },
    pagination: {
      page: pag.page,
      limit: pag.limit,
      total: allItems.length,
      total_pages: Math.max(1, Math.ceil(allItems.length / pag.limit)),
    },
    claims_by_provider: [...providerMap.values()].map((p) => ({
      insurer_id: p.insurer_id,
      insurer_name: p.insurer_name,
      claim_count: p.claim_count,
      submitted_amount: Number(fromCents(p.submitted_cents)),
      approved_amount: Number(fromCents(p.approved_cents)),
      pending_review_amount: Number(fromCents(p.pending_review_cents)),
      rejected_amount: Number(fromCents(p.rejected_cents)),
      amount_received: Number(fromCents(p.received_cents)),
      remaining_receivable: Number(fromCents(p.remaining_cents)),
    })),
    claims_by_status: [...statusMap.values()].map((s) => ({
      status: s.status,
      claim_count: s.claim_count,
      submitted_amount: Number(fromCents(s.submitted_cents)),
      approved_amount: Number(fromCents(s.approved_cents)),
      amount_received: Number(fromCents(s.received_cents)),
      remaining_receivable: Number(fromCents(s.remaining_cents)),
    })),
    insurers,
    items: pagedItems,
  };
}

async function getCashierPerformance({ from = null, to = null, cashierId = null, facilityId = null, facilityIds = null, page = 1, limit = 50 } = {}) {
  const range = normalizeDateRange(from, to);
  const facId = facilityId ? Number(facilityId) : null;
  const effFacilityIds = Array.isArray(facilityIds) ? facilityIds.map(Number) : (facId ? [facId] : null);
  const kigaliToday = getKigaliTodayDate();
  const pag = normalizePagination(page, limit, 250);

  const payFilter = buildDateAndFacilityFilter('p', 'paid_at', { ...range, facilityId: facId, facilityIds: effFacilityIds, joinInvAlias: 'i' });
  const cashierCond = cashierId ? ' AND p.received_by = ?' : '';
  const payParams = [...payFilter.params, ...(cashierId ? [Number(cashierId)] : [])];

  const [payRows] = await pool.execute(
    `SELECT p.received_by AS cashier_id, u.full_name AS cashier_name,
            p.method, p.status, COALESCE(p.approval_status, 'approved') AS approval_status,
            p.cash_resolution_status,
            COALESCE(p.payment_direction, 'inflow') AS payment_direction,
            COUNT(*) AS txn_count, COALESCE(SUM(p.amount), 0) AS total_amount
     FROM payments p
     JOIN users u ON u.id = p.received_by
     JOIN invoices i ON i.id = p.invoice_id
     WHERE 1=1 ${payFilter.sql}${cashierCond}
     GROUP BY p.received_by, u.full_name, p.method, p.status, COALESCE(p.approval_status, 'approved'), p.cash_resolution_status, COALESCE(p.payment_direction, 'inflow')`,
    payParams
  );

  const cashierMap = new Map();
  const ensureCashier = (id, name) => {
    const key = Number(id);
    if (!cashierMap.has(key)) {
      cashierMap.set(key, {
        cashier_id: key,
        cashier_name: name,
        collections_cents: 0,
        cash_received_cents: 0,
        other_methods_cents: 0,
        transaction_count: 0,
        by_method: { cash: 0, momo: 0, airtel: 0, card: 0, bank: 0, insurance: 0 },
        pending_approvals_count: 0,
        pending_approvals_cents: 0,
        rejected_count: 0,
        rejected_cents: 0,
        rejected_cash_held_cents: 0,
        rejected_cash_returned_cents: 0,
        refunds_count: 0,
        approved_refunds_cents: 0,
        reversals_count: 0,
        reversals_cents: 0,
        refund_requests_count: 0,
        post_closure_adjustment_count: 0,
        post_closure_adjustment_cents: 0,
        exceptional_signoff_count: 0,
        shift_count: 0,
      });
    }
    return cashierMap.get(key);
  };

  for (const r of payRows) {
    const c = ensureCashier(r.cashier_id, r.cashier_name);
    const amtCents = toCents(r.total_amount || 0);
    const cnt = Number(r.txn_count || 0);

    if (r.status === 'reversed') {
      c.reversals_count += cnt;
      c.reversals_cents += amtCents;
      continue;
    }

    if (r.approval_status === 'pending_approval') {
      c.pending_approvals_count += cnt;
      c.pending_approvals_cents += amtCents;
      continue;
    }

    if (r.approval_status === 'rejected') {
      c.rejected_count += cnt;
      c.rejected_cents += amtCents;
      if (['held_in_drawer', 'under_investigation'].includes(r.cash_resolution_status)) {
        c.rejected_cash_held_cents += amtCents;
      } else if (r.cash_resolution_status === 'returned_to_patient') {
        c.rejected_cash_returned_cents += amtCents;
      }
      continue;
    }

    if (r.status === 'recorded' && r.approval_status === 'approved') {
      if (r.payment_direction === 'inflow') {
        c.collections_cents += amtCents;
        c.transaction_count += cnt;
        if (r.method === 'cash') c.cash_received_cents += amtCents;
        else c.other_methods_cents += amtCents;
        if (Object.prototype.hasOwnProperty.call(c.by_method, r.method)) {
          c.by_method[r.method] = Number(fromCents(toCents(c.by_method[r.method]) + amtCents));
        }
      } else if (r.payment_direction === 'outflow') {
        c.refunds_count += cnt;
        c.approved_refunds_cents += amtCents;
      }
    }
  }

  // Refund requests per requester (facility-scoped via invoice)
  const rrFilter = buildDateAndFacilityFilter('rr', 'created_at', { ...range, facilityId: facId, facilityIds: effFacilityIds, joinInvAlias: 'i' });
  const rrCashCond = cashierId ? ' AND rr.requested_by = ?' : '';
  const [rrRows] = await pool.execute(
    `SELECT rr.requested_by AS cashier_id, u.full_name AS cashier_name,
            COUNT(*) AS req_count,
            COALESCE(SUM(CASE WHEN rr.status IN ('approved','executed') THEN rr.requested_amount ELSE 0 END), 0) AS approved_amount
     FROM refund_requests rr
     JOIN users u ON u.id = rr.requested_by
     JOIN invoices i ON i.id = rr.invoice_id
     WHERE 1=1 ${rrFilter.sql}${rrCashCond}
     GROUP BY rr.requested_by, u.full_name`,
    [...rrFilter.params, ...(cashierId ? [Number(cashierId)] : [])]
  );
  for (const r of rrRows) {
    const c = ensureCashier(r.cashier_id, r.cashier_name);
    c.refund_requests_count = Number(r.req_count || 0);
  }

  // Full-dataset Cashier Shifts (NO LIMIT 100 on aggregates!)
  const shFilter = buildDateAndFacilityFilter('cs', 'opened_at', { ...range, facilityId: facId, facilityIds: effFacilityIds });
  const shCashCond = cashierId ? ' AND cs.cashier_id = ?' : '';
  const shParams = [...shFilter.params, ...(cashierId ? [Number(cashierId)] : [])];

  const [[shiftAgg]] = await pool.execute(
    `SELECT COUNT(*) AS shift_count,
            COALESCE(SUM(cs.opening_balance), 0) AS opening_balance_total,
            COALESCE(SUM(cs.total_cash_in), 0) AS total_cash_in,
            COALESCE(SUM(cs.total_other_in), 0) AS total_other_in,
            COALESCE(SUM(cs.total_refunds), 0) AS total_refunds,
            COALESCE(SUM(cs.total_reversals), 0) AS total_reversals,
            COALESCE(SUM(cs.total_pending_approval), 0) AS total_pending_approval,
            COALESCE(SUM(cs.total_approved), 0) AS total_approved,
            COALESCE(SUM(cs.total_rejected), 0) AS total_rejected,
            COALESCE(SUM(cs.total_rejected_held), 0) AS total_rejected_held,
            COALESCE(SUM(cs.total_rejected_returned), 0) AS total_rejected_returned,
            COALESCE(SUM(cs.post_closure_adjustment_count), 0) AS post_closure_adjustment_count,
            COALESCE(SUM(cs.post_closure_adjustment_amount), 0) AS post_closure_adjustment_amount,
            SUM(CASE WHEN cs.exceptional_signoff = 1 THEN 1 ELSE 0 END) AS exceptional_signoff_count,
            COALESCE(SUM(CASE WHEN cs.exceptional_signoff = 1 THEN COALESCE(cs.exceptional_outstanding_amount, 0) ELSE 0 END), 0) AS exceptional_outstanding_amount,
            COALESCE(SUM(cs.expected_cash_closing), 0) AS expected_cash_closing_total,
            COALESCE(SUM(COALESCE(cs.actual_cash_closing, 0)), 0) AS actual_cash_closing_total,
            COALESCE(SUM(COALESCE(cs.variance_amount, 0)), 0) AS variance_total
     FROM cashier_shifts cs
     WHERE 1=1 ${shFilter.sql}${shCashCond}`,
    shParams
  );

  // Per-cashier shift aggregates (unbounded)
  const [cashierShiftAggRows] = await pool.execute(
    `SELECT cs.cashier_id, u.full_name AS cashier_name,
            COUNT(*) AS shift_count,
            COALESCE(SUM(cs.post_closure_adjustment_count), 0) AS post_closure_adjustment_count,
            COALESCE(SUM(cs.post_closure_adjustment_amount), 0) AS post_closure_adjustment_amount,
            SUM(CASE WHEN cs.exceptional_signoff = 1 THEN 1 ELSE 0 END) AS exceptional_signoff_count
     FROM cashier_shifts cs
     JOIN users u ON u.id = cs.cashier_id
     WHERE 1=1 ${shFilter.sql}${shCashCond}
     GROUP BY cs.cashier_id, u.full_name`,
    shParams
  );
  for (const sr of cashierShiftAggRows) {
    const c = ensureCashier(sr.cashier_id, sr.cashier_name);
    c.shift_count = Number(sr.shift_count || 0);
    c.post_closure_adjustment_count = Number(sr.post_closure_adjustment_count || 0);
    c.post_closure_adjustment_cents = toCents(sr.post_closure_adjustment_amount || 0);
    c.exceptional_signoff_count = Number(sr.exceptional_signoff_count || 0);
  }

  // Paginated shift detail rows
  const totalShifts = Number(shiftAgg?.shift_count || 0);
  const [shiftRows] = await pool.execute(
    `SELECT cs.*, u.full_name AS cashier_name, u_rev.full_name AS reviewed_by_name,
            u_exc.full_name AS exceptional_signoff_by_name
     FROM cashier_shifts cs
     JOIN users u ON u.id = cs.cashier_id
     LEFT JOIN users u_rev ON u_rev.id = cs.reviewed_by
     LEFT JOIN users u_exc ON u_exc.id = cs.exceptional_signoff_by
     WHERE 1=1 ${shFilter.sql}${shCashCond}
     ORDER BY cs.id DESC
     LIMIT ${pag.limit} OFFSET ${pag.offset}`,
    shParams
  );

  const cashiers = [...cashierMap.values()].map((c) => ({
    cashier_id: c.cashier_id,
    cashier_name: c.cashier_name,
    collections_total: Number(fromCents(c.collections_cents)),
    cash_received: Number(fromCents(c.cash_received_cents)),
    other_methods_received: Number(fromCents(c.other_methods_cents)),
    transaction_count: c.transaction_count,
    by_method: c.by_method,
    pending_approvals_count: c.pending_approvals_count,
    pending_approvals_amount: Number(fromCents(c.pending_approvals_cents)),
    rejected_count: c.rejected_count,
    rejected_amount: Number(fromCents(c.rejected_cents)),
    rejected_cash_held_amount: Number(fromCents(c.rejected_cash_held_cents)),
    rejected_cash_returned_amount: Number(fromCents(c.rejected_cash_returned_cents)),
    refund_requests_count: c.refund_requests_count,
    refunds_count: c.refunds_count,
    approved_refunds_total: Number(fromCents(c.approved_refunds_cents)),
    reversals_count: c.reversals_count,
    reversals_total: Number(fromCents(c.reversals_cents)),
    post_closure_adjustment_count: c.post_closure_adjustment_count,
    post_closure_adjustment_amount: Number(fromCents(c.post_closure_adjustment_cents)),
    exceptional_signoff_count: c.exceptional_signoff_count,
    shift_count: c.shift_count,
  }));

  // GL Control reconciliation for Cash (1010) and Bank (1020)
  const coaMap = await getTrialBalanceControlMap(facId, effFacilityIds);
  const gl1010 = toCents(coaMap['1010']?.net_balance || 0);
  const gl1020 = toCents(coaMap['1020']?.net_balance || 0);
  const totalCashCents = cashiers.reduce((s, c) => s + toCents(c.cash_received), 0);
  const totalOtherCents = cashiers.reduce((s, c) => s + toCents(c.other_methods_received), 0);

  return {
    reporting_period: { from: range.from || 'All time', to: range.to || kigaliToday, timezone: 'Africa/Kigali' },
    currency: 'RWF',
    summary: {
      shift_count: totalShifts,
      opening_balance_total: Number(fromCents(toCents(shiftAgg?.opening_balance_total || 0))),
      total_cash_in: Number(fromCents(toCents(shiftAgg?.total_cash_in || 0))),
      total_other_in: Number(fromCents(toCents(shiftAgg?.total_other_in || 0))),
      total_refunds: Number(fromCents(toCents(shiftAgg?.total_refunds || 0))),
      total_reversals: Number(fromCents(toCents(shiftAgg?.total_reversals || 0))),
      total_pending_approval: Number(fromCents(toCents(shiftAgg?.total_pending_approval || 0))),
      total_approved: Number(fromCents(toCents(shiftAgg?.total_approved || 0))),
      total_rejected: Number(fromCents(toCents(shiftAgg?.total_rejected || 0))),
      total_rejected_held: Number(fromCents(toCents(shiftAgg?.total_rejected_held || 0))),
      total_rejected_returned: Number(fromCents(toCents(shiftAgg?.total_rejected_returned || 0))),
      post_closure_adjustment_count: Number(shiftAgg?.post_closure_adjustment_count || 0),
      post_closure_adjustment_amount: Number(fromCents(toCents(shiftAgg?.post_closure_adjustment_amount || 0))),
      exceptional_signoff_count: Number(shiftAgg?.exceptional_signoff_count || 0),
      exceptional_outstanding_amount: Number(fromCents(toCents(shiftAgg?.exceptional_outstanding_amount || 0))),
      expected_cash_closing_total: Number(fromCents(toCents(shiftAgg?.expected_cash_closing_total || 0))),
      actual_cash_closing_total: Number(fromCents(toCents(shiftAgg?.actual_cash_closing_total || 0))),
      variance_total: Number(fromCents(toCents(shiftAgg?.variance_total || 0))),
      gl_reconciliation: {
        cash_account_1010_gl: Number(fromCents(gl1010)),
        cash_collections_subledger: Number(fromCents(totalCashCents)),
        cash_variance: Number(fromCents(gl1010 - totalCashCents)),
        bank_account_1020_gl: Number(fromCents(gl1020)),
        non_cash_collections_subledger: Number(fromCents(totalOtherCents)),
        bank_variance: Number(fromCents(gl1020 - totalOtherCents)),
      },
    },
    pagination: {
      page: pag.page,
      limit: pag.limit,
      total: totalShifts,
      total_pages: Math.max(1, Math.ceil(totalShifts / pag.limit)),
    },
    cashiers,
    shifts: shiftRows.map((sh) => ({
      id: Number(sh.id),
      shift_no: sh.shift_no,
      cashier_id: Number(sh.cashier_id),
      cashier_name: sh.cashier_name,
      opening_balance: Number(sh.opening_balance || 0),
      total_cash_in: Number(sh.total_cash_in || 0),
      total_other_in: Number(sh.total_other_in || 0),
      total_refunds: Number(sh.total_refunds || 0),
      total_reversals: Number(sh.total_reversals || 0),
      total_pending_approval: Number(sh.total_pending_approval || 0),
      total_approved: Number(sh.total_approved || 0),
      total_rejected: Number(sh.total_rejected || 0),
      total_rejected_held: Number(sh.total_rejected_held || 0),
      total_rejected_returned: Number(sh.total_rejected_returned || 0),
      post_closure_adjustment_count: Number(sh.post_closure_adjustment_count || 0),
      post_closure_adjustment_amount: Number(sh.post_closure_adjustment_amount || 0),
      exceptional_signoff: Boolean(Number(sh.exceptional_signoff || 0)),
      exceptional_signoff_by_name: sh.exceptional_signoff_by_name || null,
      exceptional_signoff_at: sh.exceptional_signoff_at || null,
      exceptional_signoff_reason: sh.exceptional_signoff_reason || null,
      exceptional_outstanding_amount: sh.exceptional_outstanding_amount !== null ? Number(sh.exceptional_outstanding_amount) : null,
      expected_cash_closing: Number(sh.expected_cash_closing || 0),
      actual_cash_closing: sh.actual_cash_closing !== null ? Number(sh.actual_cash_closing) : null,
      variance_amount: sh.variance_amount !== null ? Number(sh.variance_amount) : null,
      status: sh.status,
      opened_at: sh.opened_at,
      closed_at: sh.closed_at,
      reviewed_by_name: sh.reviewed_by_name || null,
    })),
  };
}

module.exports = {
  getManagementOverview,
  getPatientOutstandingBalances,
  getInsuranceReceivables,
  getCashierPerformance,
};
