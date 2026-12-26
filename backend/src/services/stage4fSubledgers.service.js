const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { postJournalEntryTx, resolveAccountIdsByCodeTx } = require('./glPosting.service');
const accountingService = require('./accounting.service');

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

// ============================================================================
// 1. CONFIGURABLE FACILITY ACCOUNTING POLICIES
// ============================================================================

async function getAccountingPolicy({ facilityId = null } = {}) {
  const fid = facilityId ? Number(facilityId) : null;
  const [rows] = await pool.execute(
    `SELECT fap.*, u_c.full_name AS configured_by_name, u_a.full_name AS approved_by_name
     FROM facility_accounting_policies fap
     LEFT JOIN users u_c ON u_c.id = fap.configured_by
     LEFT JOIN users u_a ON u_a.id = fap.approved_by
     WHERE (fap.facility_id <=> ?) OR fap.facility_id IS NULL
     ORDER BY CASE WHEN fap.facility_id IS NULL THEN 1 ELSE 0 END ASC
     LIMIT 1`,
    [fid]
  );
  return rows[0] || {
    facility_id: fid,
    capitalization_threshold: null,
    default_depreciation_method: null,
    inventory_costing_method: null,
    interest_cash_flow_classification: 'operating',
    is_configured: false,
  };
}

async function upsertAccountingPolicy({
  facilityId = null,
  capitalizationThreshold = null,
  defaultDepreciationMethod = null,
  inventoryCostingMethod = null,
  interestCashFlowClassification = 'operating',
  actorId,
  requestMeta = {},
}) {
  if (capitalizationThreshold !== null && capitalizationThreshold !== undefined && Number(capitalizationThreshold) < 0) {
    throw new AppError(400, 'capitalization_threshold cannot be negative.', 'VALIDATION_ERROR');
  }
  if (defaultDepreciationMethod && !['straight_line', 'declining_balance'].includes(defaultDepreciationMethod)) {
    throw new AppError(400, 'Invalid default_depreciation_method.', 'VALIDATION_ERROR');
  }
  if (inventoryCostingMethod && !['weighted_average', 'fifo', 'specific_identification'].includes(inventoryCostingMethod)) {
    throw new AppError(400, 'Invalid inventory_costing_method.', 'VALIDATION_ERROR');
  }
  if (!['operating', 'financing'].includes(interestCashFlowClassification)) {
    throw new AppError(400, 'interest_cash_flow_classification must be operating or financing.', 'VALIDATION_ERROR');
  }

  const fid = facilityId ? Number(facilityId) : null;
  await withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT id FROM facility_accounting_policies WHERE facility_id <=> ? FOR UPDATE`,
      [fid]
    );
    if (existing.length > 0) {
      await conn.execute(
        `UPDATE facility_accounting_policies
         SET capitalization_threshold = ?, default_depreciation_method = ?, inventory_costing_method = ?,
             interest_cash_flow_classification = ?, configured_by = ?, approved_by = NULL, approved_at = NULL
         WHERE id = ?`,
        [
          capitalizationThreshold !== null && capitalizationThreshold !== undefined ? fromCents(toCents(capitalizationThreshold)) : null,
          defaultDepreciationMethod || null,
          inventoryCostingMethod || null,
          interestCashFlowClassification,
          actorId,
          existing[0].id,
        ]
      );
    } else {
      await conn.execute(
        `INSERT INTO facility_accounting_policies
           (facility_id, capitalization_threshold, default_depreciation_method, inventory_costing_method, interest_cash_flow_classification, configured_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          fid,
          capitalizationThreshold !== null && capitalizationThreshold !== undefined ? fromCents(toCents(capitalizationThreshold)) : null,
          defaultDepreciationMethod || null,
          inventoryCostingMethod || null,
          interestCashFlowClassification,
          actorId,
        ]
      );
    }
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'facility_accounting_policies',
        recordId: fid || 0,
        newValue: {
          facility_id: fid,
          capitalization_threshold: capitalizationThreshold,
          default_depreciation_method: defaultDepreciationMethod,
          inventory_costing_method: inventoryCostingMethod,
          interest_cash_flow_classification: interestCashFlowClassification,
        },
        ...requestMeta,
      },
      conn
    );
  });
  return getAccountingPolicy({ facilityId: fid });
}

// ============================================================================
// 2. FIXED ASSET FINANCIAL SUBLEDGER
// ============================================================================

async function listFixedAssets({ facilityId = null, facilityIds = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (status) {
    where += ' AND fa.status = ?';
    params.push(status);
  }
  where += facInSql('fa.facility_id', effFacIds, params);

  const [rows] = await pool.execute(
    `SELECT fa.*, f.name AS facility_name, d.name AS department_name,
            v.name AS supplier_name, u_c.full_name AS custodian_name,
            u_cr.full_name AS created_by_name, u_ap.full_name AS approved_by_name
     FROM fixed_assets fa
     JOIN facilities f ON f.id = fa.facility_id
     LEFT JOIN departments d ON d.id = fa.department_id
     LEFT JOIN ap_vendors v ON v.id = fa.supplier_vendor_id
     LEFT JOIN users u_c ON u_c.id = fa.custodian_user_id
     LEFT JOIN users u_cr ON u_cr.id = fa.created_by
     LEFT JOIN users u_ap ON u_ap.id = fa.approved_by
     ${where}
     ORDER BY fa.id DESC`,
    params
  );
  return rows;
}

async function registerFixedAsset({
  assetCode = null,
  assetName,
  assetClassification,
  serialNumber = null,
  description = null,
  supplierVendorId = null,
  acquisitionSourceType = 'supplier_invoice',
  acquisitionReference = null,
  apBillId = null,
  purchaseDate,
  acquisitionCost,
  facilityId,
  departmentId = null,
  locationText = null,
  custodianUserId = null,
  supportingDocRef = null,
  depreciationMethod = 'straight_line',
  usefulLifeMonths = null,
  residualValue = 0,
  depreciationStartDate = null,
  depreciationFrequency = 'monthly',
  assetGlAccountId = null,
  accumDepGlAccountId = null,
  depExpenseGlAccountId = null,
  actorId,
  requestMeta = {},
}) {
  const costCents = toCents(acquisitionCost);
  const resCents = toCents(residualValue || 0);
  if (!assetName || !assetClassification || !facilityId || !purchaseDate) {
    throw new AppError(400, 'asset_name, asset_classification, facility_id, and purchase_date are required.', 'VALIDATION_ERROR');
  }
  if (costCents <= 0) throw new AppError(400, 'acquisition_cost must be greater than 0.', 'VALIDATION_ERROR');
  if (resCents < 0 || resCents > costCents) {
    throw new AppError(400, 'residual_value must be between 0 and acquisition_cost.', 'VALIDATION_ERROR');
  }
  if (depreciationMethod !== 'none' && (!usefulLifeMonths || Number(usefulLifeMonths) <= 0)) {
    throw new AppError(400, 'useful_life_months (> 0) is required for depreciable assets.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const codeMap = await resolveAccountIdsByCodeTx(conn, ['1500', '1590', '5040']);
    const effAssetGl = assetGlAccountId || codeMap?.['1500'];
    const effAccumGl = accumDepGlAccountId || codeMap?.['1590'];
    const effExpGl = depExpenseGlAccountId || codeMap?.['5040'];
    if (!effAssetGl || !effAccumGl || !effExpGl) {
      throw new AppError(500, 'Fixed asset GL accounts (1500, 1590, 5040) are not configured.', 'GL_CONFIG_ERROR');
    }

    const code = String(assetCode || generateCode('AST')).trim().slice(0, 40);
    const pDate = formatDateOnly(purchaseDate);
    const dStart = formatDateOnly(depreciationStartDate) || pDate;

    const [ins] = await conn.execute(
      `INSERT INTO fixed_assets
         (asset_code, asset_name, asset_classification, serial_number, description, supplier_vendor_id,
          acquisition_source_type, acquisition_reference, ap_bill_id, purchase_date, acquisition_cost,
          facility_id, department_id, location_text, custodian_user_id, supporting_doc_ref,
          depreciation_method, useful_life_months, residual_value, depreciation_start_date, depreciation_frequency,
          accumulated_depreciation, impairment_amount, net_book_value,
          asset_gl_account_id, accum_dep_gl_account_id, dep_expense_gl_account_id, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, ?, ?, ?, ?, 'draft', ?)`,
      [
        code, String(assetName).trim().slice(0, 150), String(assetClassification).trim().slice(0, 80),
        serialNumber || null, description || null, supplierVendorId || null,
        acquisitionSourceType, acquisitionReference || null, apBillId || null, pDate, fromCents(costCents),
        Number(facilityId), departmentId || null, locationText || null, custodianUserId || null, supportingDocRef || null,
        depreciationMethod, usefulLifeMonths ? Number(usefulLifeMonths) : null, fromCents(resCents), dStart, depreciationFrequency,
        fromCents(costCents), effAssetGl, effAccumGl, effExpGl, actorId,
      ]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'fixed_assets', recordId: ins.insertId, newValue: { asset_code: code, acquisition_cost: fromCents(costCents), facility_id: Number(facilityId) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function capitalizeFixedAsset({ assetId, capitalizationDate = null, creditAccountCode = '2010', creditAccountId = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ? FOR UPDATE`, [assetId]);
    if (rows.length === 0) throw new AppError(404, 'Fixed asset not found.', 'ASSET_NOT_FOUND');
    const asset = rows[0];
    if (asset.status !== 'draft' || asset.capitalization_je_id) {
      throw new AppError(409, `Asset ${asset.asset_code} is already in status '${asset.status}'.`, 'ALREADY_CAPITALIZED');
    }
    if (Number(asset.created_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: asset registrar cannot approve capitalization.', 'SELF_APPROVAL_BLOCKED');
    }

    // Enforce configured facility capitalization threshold if set
    const [polRows] = await conn.execute(
      `SELECT capitalization_threshold FROM facility_accounting_policies
       WHERE (facility_id = ? OR facility_id IS NULL) AND capitalization_threshold IS NOT NULL
       ORDER BY CASE WHEN facility_id IS NULL THEN 1 ELSE 0 END ASC LIMIT 1`,
      [asset.facility_id]
    );
    if (polRows.length > 0 && toCents(asset.acquisition_cost) < toCents(polRows[0].capitalization_threshold)) {
      throw new AppError(
        409,
        `Asset cost (${asset.acquisition_cost}) is below configured capitalization threshold (${polRows[0].capitalization_threshold}); expense it instead.`,
        'BELOW_CAPITALIZATION_THRESHOLD'
      );
    }

    let crAcctId = creditAccountId ? Number(creditAccountId) : null;
    if (!crAcctId) {
      const code = asset.acquisition_source_type === 'donation' ? '3000' : (creditAccountCode || '2010');
      const map = await resolveAccountIdsByCodeTx(conn, [code]);
      crAcctId = map?.[code];
    }
    if (!crAcctId) throw new AppError(400, 'Valid credit GL account is required for capitalization.', 'GL_CONFIG_ERROR');

    const capDate = formatDateOnly(capitalizationDate) || formatDateOnly(asset.purchase_date) || new Date().toISOString().slice(0, 10);
    const je = await postJournalEntryTx(conn, {
      entryDate: capDate,
      sourceType: 'asset_purchase',
      sourceId: asset.id,
      description: `Capitalize asset ${asset.asset_code}: ${asset.asset_name}`,
      lines: [
        { accountId: asset.asset_gl_account_id, debitAmount: asset.acquisition_cost, creditAmount: 0, memo: asset.asset_code },
        { accountId: crAcctId, debitAmount: 0, creditAmount: asset.acquisition_cost, memo: asset.acquisition_reference || asset.asset_code },
      ],
      actorId,
      facilityId: asset.facility_id,
      requestMeta,
    });

    await conn.execute(
      `UPDATE fixed_assets SET status = 'capitalized', capitalization_date = ?, capitalization_je_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [capDate, je.id, actorId, asset.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'fixed_assets', recordId: asset.id, newValue: { status: 'capitalized', capitalization_je_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ?`, [asset.id]);
    return updated[0];
  });
}

async function generateDepreciationRun({ assetId, periodKey, periodStart, periodEnd, actorId, requestMeta = {} }) {
  const pKey = String(periodKey || '').trim().slice(0, 16);
  const pStart = formatDateOnly(periodStart);
  const pEnd = formatDateOnly(periodEnd);
  if (!pKey || !pStart || !pEnd || pStart > pEnd) {
    throw new AppError(400, 'period_key, period_start, and period_end (start <= end) are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ? FOR UPDATE`, [assetId]);
    if (rows.length === 0) throw new AppError(404, 'Fixed asset not found.', 'ASSET_NOT_FOUND');
    const asset = rows[0];
    if (asset.status !== 'capitalized') {
      throw new AppError(409, `Only capitalized assets can be depreciated (current: ${asset.status}).`, 'INVALID_ASSET_STATUS');
    }
    if (asset.depreciation_method === 'none' || !asset.useful_life_months) {
      throw new AppError(409, 'Asset is configured as non-depreciable.', 'NON_DEPRECIABLE_ASSET');
    }

    const nbvCents = toCents(asset.net_book_value);
    const resCents = toCents(asset.residual_value);
    const maxDepCents = Math.max(0, nbvCents - resCents);
    if (maxDepCents <= 0) {
      throw new AppError(409, 'Asset is already fully depreciated to residual value.', 'FULLY_DEPRECIATED');
    }

    const costCents = toCents(asset.acquisition_cost);
    const lifeMonths = Number(asset.useful_life_months);
    const freqFactor = asset.depreciation_frequency === 'annual' ? 12 : asset.depreciation_frequency === 'quarterly' ? 3 : 1;
    let rawDepCents;
    if (asset.depreciation_method === 'declining_balance') {
      const ratePerMonth = 2 / lifeMonths;
      rawDepCents = Math.round(nbvCents * ratePerMonth * freqFactor);
    } else {
      rawDepCents = Math.round(((costCents - resCents) / lifeMonths) * freqFactor);
    }
    const depCents = Math.min(maxDepCents, Math.max(1, rawDepCents));
    const newAccumCents = toCents(asset.accumulated_depreciation) + depCents;
    const newNbvCents = nbvCents - depCents;

    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO fixed_asset_depreciation_runs
           (asset_id, period_key, period_start, period_end, depreciation_amount, accumulated_after, nbv_after, status, prepared_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
        [asset.id, pKey, pStart, pEnd, fromCents(depCents), fromCents(newAccumCents), fromCents(newNbvCents), actorId]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, `Depreciation run already exists for asset ${asset.asset_code} and period ${pKey}.`, 'DUPLICATE_DEPRECIATION');
      }
      throw err;
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'fixed_asset_depreciation_runs', recordId: ins.insertId, newValue: { asset_id: asset.id, period_key: pKey, depreciation_amount: fromCents(depCents) }, ...requestMeta },
      conn
    );
    const [out] = await conn.execute(`SELECT * FROM fixed_asset_depreciation_runs WHERE id = ?`, [ins.insertId]);
    return out[0];
  });
}

async function approveDepreciationRun({ runId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rRows] = await conn.execute(`SELECT * FROM fixed_asset_depreciation_runs WHERE id = ? FOR UPDATE`, [runId]);
    if (rRows.length === 0) throw new AppError(404, 'Depreciation run not found.', 'DEPRECIATION_RUN_NOT_FOUND');
    const run = rRows[0];
    if (run.status !== 'pending_approval') {
      throw new AppError(409, `Depreciation run is already '${run.status}'.`, 'INVALID_STATUS');
    }
    if (Number(run.prepared_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: preparer cannot approve their own depreciation posting.', 'SELF_APPROVAL_BLOCKED');
    }

    const [aRows] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ? FOR UPDATE`, [run.asset_id]);
    const asset = aRows[0];
    const je = await postJournalEntryTx(conn, {
      entryDate: run.period_end,
      sourceType: 'asset_depreciation',
      sourceId: run.id,
      description: `Depreciation ${asset.asset_code} (${run.period_key})`,
      lines: [
        { accountId: asset.dep_expense_gl_account_id, debitAmount: run.depreciation_amount, creditAmount: 0, memo: run.period_key },
        { accountId: asset.accum_dep_gl_account_id, debitAmount: 0, creditAmount: run.depreciation_amount, memo: asset.asset_code },
      ],
      actorId,
      facilityId: asset.facility_id,
      requestMeta,
    });

    const newAccumCents = toCents(asset.accumulated_depreciation) + toCents(run.depreciation_amount);
    const newNbvCents = toCents(asset.acquisition_cost) - newAccumCents - toCents(asset.impairment_amount);
    await conn.execute(
      `UPDATE fixed_assets SET accumulated_depreciation = ?, net_book_value = ? WHERE id = ?`,
      [fromCents(newAccumCents), fromCents(Math.max(0, newNbvCents)), asset.id]
    );
    await conn.execute(
      `UPDATE fixed_asset_depreciation_runs SET status = 'posted', journal_entry_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [je.id, actorId, run.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'fixed_asset_depreciation_runs', recordId: run.id, newValue: { status: 'posted', journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM fixed_asset_depreciation_runs WHERE id = ?`, [run.id]);
    return updated[0];
  });
}

async function requestAssetDisposal({
  assetId,
  disposalType = 'sale',
  disposalDate,
  reason,
  supportingDocRef = null,
  proceedsAmount = 0,
  proceedsAccountId = null,
  actorId,
  requestMeta = {},
}) {
  const procCents = toCents(proceedsAmount || 0);
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'Disposal reason is required.', 'VALIDATION_ERROR');
  }
  if (procCents > 0 && !proceedsAccountId) {
    throw new AppError(400, 'proceeds_account_id is required when proceeds_amount > 0.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ? FOR UPDATE`, [assetId]);
    if (rows.length === 0) throw new AppError(404, 'Fixed asset not found.', 'ASSET_NOT_FOUND');
    const asset = rows[0];
    if (asset.status !== 'capitalized') {
      throw new AppError(409, `Asset in status '${asset.status}' cannot be disposed.`, 'INVALID_ASSET_STATUS');
    }

    const costCents = toCents(asset.acquisition_cost);
    const accumCents = toCents(asset.accumulated_depreciation) + toCents(asset.impairment_amount);
    const nbvCents = Math.max(0, costCents - accumCents);
    const gainLossCents = procCents - nbvCents;

    const [ins] = await conn.execute(
      `INSERT INTO fixed_asset_disposals
         (asset_id, disposal_type, disposal_date, reason, supporting_doc_ref, proceeds_amount, proceeds_account_id,
          cost_removed, accum_dep_removed, nbv_at_disposal, gain_loss_amount, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
      [
        asset.id, disposalType, formatDateOnly(disposalDate) || new Date().toISOString().slice(0, 10),
        String(reason).trim().slice(0, 255), supportingDocRef || null, fromCents(procCents), proceedsAccountId || null,
        fromCents(costCents), fromCents(accumCents), fromCents(nbvCents), fromCents(gainLossCents), actorId,
      ]
    );
    await conn.execute(`UPDATE fixed_assets SET status = 'disposal_pending' WHERE id = ?`, [asset.id]);
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'fixed_asset_disposals', recordId: ins.insertId, newValue: { asset_id: asset.id, disposal_type: disposalType, gain_loss_amount: fromCents(gainLossCents) }, ...requestMeta },
      conn
    );
    const [out] = await conn.execute(`SELECT * FROM fixed_asset_disposals WHERE id = ?`, [ins.insertId]);
    return out[0];
  });
}

async function approveAssetDisposal({ disposalId, decisionReason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [dRows] = await conn.execute(`SELECT * FROM fixed_asset_disposals WHERE id = ? FOR UPDATE`, [disposalId]);
    if (dRows.length === 0) throw new AppError(404, 'Asset disposal not found.', 'DISPOSAL_NOT_FOUND');
    const disp = dRows[0];
    if (disp.status !== 'pending_approval') {
      throw new AppError(409, `Disposal is already '${disp.status}'.`, 'INVALID_STATUS');
    }
    if (Number(disp.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve their own disposal.', 'SELF_APPROVAL_BLOCKED');
    }

    const [aRows] = await conn.execute(`SELECT * FROM fixed_assets WHERE id = ? FOR UPDATE`, [disp.asset_id]);
    const asset = aRows[0];
    const codeMap = await resolveAccountIdsByCodeTx(conn, ['4080', '5080']);
    const lines = [];
    const procCents = toCents(disp.proceeds_amount);
    const accumCents = toCents(disp.accum_dep_removed);
    const costCents = toCents(disp.cost_removed);
    const gainLossCents = toCents(disp.gain_loss_amount);

    if (procCents > 0) {
      lines.push({ accountId: disp.proceeds_account_id, debitAmount: fromCents(procCents), creditAmount: 0, memo: `Proceeds ${asset.asset_code}` });
    }
    if (accumCents > 0) {
      lines.push({ accountId: asset.accum_dep_gl_account_id, debitAmount: fromCents(accumCents), creditAmount: 0, memo: `Remove accum dep ${asset.asset_code}` });
    }
    if (gainLossCents < 0) {
      if (!codeMap?.['5080']) throw new AppError(500, 'Loss on disposal account 5080 missing.', 'GL_CONFIG_ERROR');
      lines.push({ accountId: codeMap['5080'], debitAmount: fromCents(Math.abs(gainLossCents)), creditAmount: 0, memo: `Loss on disposal ${asset.asset_code}` });
    }
    lines.push({ accountId: asset.asset_gl_account_id, debitAmount: 0, creditAmount: fromCents(costCents), memo: `Derecognize ${asset.asset_code}` });
    if (gainLossCents > 0) {
      if (!codeMap?.['4080']) throw new AppError(500, 'Gain on disposal account 4080 missing.', 'GL_CONFIG_ERROR');
      lines.push({ accountId: codeMap['4080'], debitAmount: 0, creditAmount: fromCents(gainLossCents), memo: `Gain on disposal ${asset.asset_code}` });
    }

    const je = await postJournalEntryTx(conn, {
      entryDate: disp.disposal_date,
      sourceType: 'asset_disposal',
      sourceId: disp.id,
      description: `Dispose asset ${asset.asset_code} (${disp.disposal_type})`,
      lines,
      actorId,
      facilityId: asset.facility_id,
      requestMeta,
    });

    await conn.execute(
      `UPDATE fixed_asset_disposals SET status = 'approved', journal_entry_id = ?, approved_by = ?, approved_at = NOW(), decision_reason = ? WHERE id = ?`,
      [je.id, actorId, decisionReason || null, disp.id]
    );
    await conn.execute(
      `UPDATE fixed_assets SET status = 'disposed', net_book_value = 0.00 WHERE id = ?`,
      [asset.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'fixed_asset_disposals', recordId: disp.id, newValue: { status: 'approved', journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM fixed_asset_disposals WHERE id = ?`, [disp.id]);
    return updated[0];
  });
}

async function getFixedAssetReconciliation({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('facility_id', effFacIds, params);

  const [[subRow]] = await pool.execute(
    `SELECT COUNT(*) AS asset_count,
            COALESCE(SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN acquisition_cost ELSE 0 END), 0) AS gross_cost,
            COALESCE(SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN accumulated_depreciation ELSE 0 END), 0) AS accum_dep,
            COALESCE(SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN net_book_value ELSE 0 END), 0) AS net_book_value
     FROM fixed_assets
     WHERE 1=1${facSql}`,
    params
  );

  const tb = await accountingService.getTrialBalance({ facilityIds: effFacIds });
  const byCode = Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));
  const glGross = Number(byCode['1500']?.net_balance || 0);
  const glAccumDep = Number(byCode['1590']?.net_balance || 0);
  const subGross = Number(subRow?.gross_cost || 0);
  const subAccumDep = Number(subRow?.accum_dep || 0);

  return {
    asset_count: Number(subRow?.asset_count || 0),
    subledger_gross_cost: subGross,
    subledger_accum_dep: subAccumDep,
    subledger_nbv: Number(subRow?.net_book_value || 0),
    gl_1500_gross_cost: glGross,
    gl_1590_accum_dep: glAccumDep,
    gl_nbv: Number((glGross - glAccumDep).toFixed(2)),
    gross_variance: Number((subGross - glGross).toFixed(2)),
    accum_dep_variance: Number((subAccumDep - glAccumDep).toFixed(2)),
    is_reconciled: Math.abs(subGross - glGross) < 0.01 && Math.abs(subAccumDep - glAccumDep) < 0.01,
  };
}

// ============================================================================
// 3. INVENTORY VALUATION & FINANCIAL INTEGRATION
// ============================================================================

async function getInventoryValuationSummary({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const [[drugAgg]] = await pool.execute(
    `SELECT COUNT(*) AS sku_count,
            COALESCE(SUM(stock_qty), 0) AS total_units,
            SUM(CASE WHEN unit_cost IS NULL THEN 1 ELSE 0 END) AS unvalued_skus,
            COALESCE(SUM(CASE WHEN unit_cost IS NOT NULL THEN stock_qty * unit_cost ELSE 0 END), 0) AS valued_amount,
            SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date < CURDATE() THEN stock_qty ELSE 0 END) AS expired_units,
            COALESCE(SUM(CASE WHEN expiry_date IS NOT NULL AND expiry_date < CURDATE() AND unit_cost IS NOT NULL THEN stock_qty * unit_cost ELSE 0 END), 0) AS expired_valued_amount
     FROM drugs WHERE is_active = 1`
  );

  const cParams = [];
  const cFacSql = facInSql('st.facility_id', effFacIds, cParams);
  const [[consAgg]] = await pool.execute(
    `SELECT COUNT(*) AS sku_count,
            COALESCE(SUM(ci.stock_qty), 0) AS total_units,
            SUM(CASE WHEN ci.unit_cost IS NULL THEN 1 ELSE 0 END) AS unvalued_skus,
            COALESCE(SUM(CASE WHEN ci.unit_cost IS NOT NULL THEN ci.stock_qty * ci.unit_cost ELSE 0 END), 0) AS valued_amount
     FROM consumable_items ci
     LEFT JOIN stores st ON st.id = ci.store_id
     WHERE ci.is_active = 1${cFacSql}`,
    cParams
  );

  const evParams = [];
  const evFacSql = facInSql('ive.facility_id', effFacIds, evParams);
  const [events] = await pool.execute(
    `SELECT ive.*, u_p.full_name AS performed_by_name, u_a.full_name AS approved_by_name
     FROM inventory_valuation_events ive
     LEFT JOIN users u_p ON u_p.id = ive.performed_by
     LEFT JOIN users u_a ON u_a.id = ive.approved_by
     WHERE 1=1${evFacSql}
     ORDER BY ive.id DESC
     LIMIT 100`,
    evParams
  );

  const tb = await accountingService.getTrialBalance({ facilityIds: effFacIds });
  const byCode = Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));
  const glInventory = Number(byCode['1200']?.net_balance || 0);
  const subTotal = Number(drugAgg?.valued_amount || 0) + Number(consAgg?.valued_amount || 0);
  const unvaluedTotal = Number(drugAgg?.unvalued_skus || 0) + Number(consAgg?.unvalued_skus || 0);

  return {
    drugs: {
      sku_count: Number(drugAgg?.sku_count || 0),
      total_units: Number(drugAgg?.total_units || 0),
      unvalued_skus: Number(drugAgg?.unvalued_skus || 0),
      valued_amount: Number(drugAgg?.valued_amount || 0),
      expired_units: Number(drugAgg?.expired_units || 0),
      expired_valued_amount: Number(drugAgg?.expired_valued_amount || 0),
    },
    consumables: {
      sku_count: Number(consAgg?.sku_count || 0),
      total_units: Number(consAgg?.total_units || 0),
      unvalued_skus: Number(consAgg?.unvalued_skus || 0),
      valued_amount: Number(consAgg?.valued_amount || 0),
    },
    subledger_valued_total: Number(subTotal.toFixed(2)),
    gl_1200_inventory: glInventory,
    valuation_variance: Number((subTotal - glInventory).toFixed(2)),
    unvalued_sku_count: unvaluedTotal,
    missing_cost_disclosure: unvaluedTotal > 0
      ? `${unvaluedTotal} active stock SKU(s) lack unit_cost; quantities are preserved without fabricated values.`
      : null,
    recent_events: events,
  };
}

async function recordInventoryValuationEvent({
  facilityId,
  storeId = null,
  itemCategory = 'consumable',
  drugId = null,
  consumableItemId = null,
  eventType,
  referenceType = null,
  referenceId = null,
  quantityDelta,
  unitCost = null,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  if (!facilityId || !eventType || !Number.isInteger(Number(quantityDelta)) || Number(quantityDelta) === 0) {
    throw new AppError(400, 'facility_id, event_type, and non-zero integer quantity_delta are required.', 'VALIDATION_ERROR');
  }
  const hasCost = unitCost !== null && unitCost !== undefined && Number(unitCost) > 0;
  const costCents = hasCost ? toCents(unitCost) : null;
  const totalDeltaCents = hasCost ? Number(quantityDelta) * costCents : null;
  const initialStatus = hasCost ? 'pending_approval' : 'unvalued';

  return withTransaction(async (conn) => {
    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO inventory_valuation_events
           (facility_id, store_id, item_category, drug_id, consumable_item_id, event_type,
            reference_type, reference_id, quantity_delta, unit_cost, total_cost_delta, status, reason, performed_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          Number(facilityId), storeId || null, itemCategory, drugId || null, consumableItemId || null, eventType,
          referenceType || null, referenceId || null, Number(quantityDelta),
          costCents !== null ? fromCents(costCents) : null,
          totalDeltaCents !== null ? fromCents(totalDeltaCents) : null,
          initialStatus, reason || null, actorId,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Duplicate inventory valuation event for source reference.', 'DUPLICATE_VALUATION_EVENT');
      }
      throw err;
    }
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'inventory_valuation_events', recordId: ins.insertId, newValue: { event_type: eventType, quantity_delta: Number(quantityDelta), status: initialStatus }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM inventory_valuation_events WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveInventoryValuationEvent({ eventId, offsetAccountCode = null, offsetAccountId = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM inventory_valuation_events WHERE id = ? FOR UPDATE`, [eventId]);
    if (rows.length === 0) throw new AppError(404, 'Inventory valuation event not found.', 'VALUATION_EVENT_NOT_FOUND');
    const ev = rows[0];
    if (ev.status !== 'pending_approval') {
      throw new AppError(409, `Valuation event in status '${ev.status}' cannot be posted.`, 'INVALID_STATUS');
    }
    if (Number(ev.performed_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: performer cannot approve their own inventory valuation adjustment.', 'SELF_APPROVAL_BLOCKED');
    }

    const totalCents = toCents(ev.total_cost_delta || 0);
    if (totalCents === 0) throw new AppError(400, 'Cannot post zero-value inventory event.', 'VALIDATION_ERROR');

    const map = await resolveAccountIdsByCodeTx(conn, ['1200', '2010', '5010', '5080', '3000']);
    const invAcctId = map?.['1200'];
    let offId = offsetAccountId ? Number(offsetAccountId) : null;
    if (!offId) {
      const defaultCode = offsetAccountCode || (ev.event_type === 'purchase_receipt' ? '2010' : ev.event_type === 'opening' ? '3000' : ['write_down', 'expired_damaged'].includes(ev.event_type) ? '5080' : '5010');
      offId = map?.[defaultCode];
    }
    if (!invAcctId || !offId) throw new AppError(500, 'Inventory GL accounts (1200 / offset) missing.', 'GL_CONFIG_ERROR');

    const absAmt = fromCents(Math.abs(totalCents));
    const lines = totalCents > 0
      ? [
          { accountId: invAcctId, debitAmount: absAmt, creditAmount: 0, memo: ev.event_type },
          { accountId: offId, debitAmount: 0, creditAmount: absAmt, memo: ev.reason || ev.event_type },
        ]
      : [
          { accountId: offId, debitAmount: absAmt, creditAmount: 0, memo: ev.reason || ev.event_type },
          { accountId: invAcctId, debitAmount: 0, creditAmount: absAmt, memo: ev.event_type },
        ];

    const je = await postJournalEntryTx(conn, {
      entryDate: new Date().toISOString().slice(0, 10),
      sourceType: `inventory_${ev.event_type}`,
      sourceId: ev.id,
      description: `Inventory ${ev.event_type} (${ev.item_category}): ${ev.reason || ev.id}`,
      lines,
      actorId,
      facilityId: ev.facility_id,
      requestMeta,
    });

    await conn.execute(
      `UPDATE inventory_valuation_events SET status = 'posted', journal_entry_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [je.id, actorId, ev.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'inventory_valuation_events', recordId: ev.id, newValue: { status: 'posted', journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM inventory_valuation_events WHERE id = ?`, [ev.id]);
    return updated[0];
  });
}

// ============================================================================
// 4. BORROWINGS & LOAN SUBLEDGER
// ============================================================================

async function listBorrowings({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('b.facility_id', effFacIds, params);
  const [rows] = await pool.execute(
    `SELECT b.*, f.name AS facility_name, u_c.full_name AS created_by_name, u_a.full_name AS approved_by_name
     FROM borrowings b
     JOIN facilities f ON f.id = b.facility_id
     LEFT JOIN users u_c ON u_c.id = b.created_by
     LEFT JOIN users u_a ON u_a.id = b.approved_by
     WHERE 1=1${facSql}
     ORDER BY b.id DESC`,
    params
  );
  return rows;
}

async function createBorrowing({
  loanNo = null,
  lenderName,
  facilityId,
  originalPrincipal,
  currency = 'RWF',
  agreementDate,
  disbursementDate = null,
  maturityDate = null,
  interestRateAnnual = null,
  interestTerms = null,
  liabilityClassification = 'non_current',
  currentPortion = 0,
  nonCurrentPortion = null,
  loanGlAccountId = null,
  bankGlAccountId = null,
  supportingDocRef = null,
  schedules = [],
  actorId,
  requestMeta = {},
}) {
  const prinCents = toCents(originalPrincipal);
  if (!lenderName || !facilityId || !agreementDate || prinCents <= 0) {
    throw new AppError(400, 'lender_name, facility_id, agreement_date, and original_principal (> 0) are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const codeMap = await resolveAccountIdsByCodeTx(conn, ['2200', '2500', '1020']);
    const effLoanGl = loanGlAccountId || (liabilityClassification === 'current' ? codeMap?.['2200'] : codeMap?.['2500']);
    const effBankGl = bankGlAccountId || codeMap?.['1020'];
    if (!effLoanGl || !effBankGl) throw new AppError(500, 'Borrowing GL accounts (2200/2500, 1020) missing.', 'GL_CONFIG_ERROR');

    const lNo = String(loanNo || generateCode('LOAN')).trim().slice(0, 40);
    const curCents = toCents(currentPortion || 0);
    const nonCurCents = nonCurrentPortion !== null && nonCurrentPortion !== undefined ? toCents(nonCurrentPortion) : Math.max(0, prinCents - curCents);

    const [ins] = await conn.execute(
      `INSERT INTO borrowings
         (loan_no, lender_name, facility_id, original_principal, outstanding_principal, accrued_interest, currency,
          agreement_date, disbursement_date, maturity_date, interest_rate_annual, interest_terms,
          liability_classification, current_portion, non_current_portion, loan_gl_account_id, bank_gl_account_id,
          supporting_doc_ref, status, created_by)
       VALUES (?, ?, ?, ?, ?, 0.00, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
      [
        lNo, String(lenderName).trim().slice(0, 150), Number(facilityId), fromCents(prinCents), fromCents(prinCents),
        String(currency || 'RWF').slice(0, 10), formatDateOnly(agreementDate), formatDateOnly(disbursementDate), formatDateOnly(maturityDate),
        interestRateAnnual !== null && interestRateAnnual !== undefined ? Number(interestRateAnnual) : null,
        interestTerms || null, liabilityClassification, fromCents(curCents), fromCents(nonCurCents),
        effLoanGl, effBankGl, supportingDocRef || null, actorId,
      ]
    );

    if (Array.isArray(schedules)) {
      for (let idx = 0; idx < schedules.length; idx += 1) {
        const s = schedules[idx];
        await conn.execute(
          `INSERT INTO borrowing_repayment_schedules (borrowing_id, installment_no, due_date, principal_due, interest_due, fee_due)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [ins.insertId, s.installment_no || idx + 1, formatDateOnly(s.due_date), fromCents(toCents(s.principal_due || 0)), fromCents(toCents(s.interest_due || 0)), fromCents(toCents(s.fee_due || 0))]
        );
      }
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'borrowings', recordId: ins.insertId, newValue: { loan_no: lNo, original_principal: fromCents(prinCents) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM borrowings WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveAndDisburseBorrowing({ borrowingId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM borrowings WHERE id = ? FOR UPDATE`, [borrowingId]);
    if (rows.length === 0) throw new AppError(404, 'Borrowing not found.', 'BORROWING_NOT_FOUND');
    const loan = rows[0];
    if (loan.status !== 'draft' || loan.disbursement_je_id) {
      throw new AppError(409, `Borrowing ${loan.loan_no} is already in status '${loan.status}'.`, 'ALREADY_DISBURSED');
    }
    if (Number(loan.created_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: creator cannot approve loan disbursement.', 'SELF_APPROVAL_BLOCKED');
    }

    const dDate = formatDateOnly(loan.disbursement_date) || formatDateOnly(loan.agreement_date) || new Date().toISOString().slice(0, 10);
    const je = await postJournalEntryTx(conn, {
      entryDate: dDate,
      sourceType: 'loan_proceeds',
      sourceId: loan.id,
      description: `Loan disbursement ${loan.loan_no} (${loan.lender_name})`,
      lines: [
        { accountId: loan.bank_gl_account_id, debitAmount: loan.original_principal, creditAmount: 0, memo: loan.loan_no },
        { accountId: loan.loan_gl_account_id, debitAmount: 0, creditAmount: loan.original_principal, memo: loan.lender_name },
      ],
      actorId,
      facilityId: loan.facility_id,
      requestMeta,
    });

    await conn.execute(
      `UPDATE borrowings SET status = 'active', disbursement_date = ?, disbursement_je_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [dDate, je.id, actorId, loan.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'borrowings', recordId: loan.id, newValue: { status: 'active', disbursement_je_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM borrowings WHERE id = ?`, [loan.id]);
    return updated[0];
  });
}

async function recordBorrowingTransaction({
  borrowingId,
  scheduleId = null,
  transactionType,
  transactionDate,
  principalAmount = 0,
  interestAmount = 0,
  feeAmount = 0,
  referenceNo,
  actorId,
  requestMeta = {},
}) {
  if (!referenceNo || !transactionType || !transactionDate) {
    throw new AppError(400, 'transaction_type, transaction_date, and reference_no are required.', 'VALIDATION_ERROR');
  }
  const pCents = toCents(principalAmount || 0);
  const iCents = toCents(interestAmount || 0);
  const fCents = toCents(feeAmount || 0);
  if (pCents + iCents + fCents <= 0) {
    throw new AppError(400, 'Transaction total must be greater than 0.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [lRows] = await conn.execute(`SELECT * FROM borrowings WHERE id = ? FOR UPDATE`, [borrowingId]);
    if (lRows.length === 0) throw new AppError(404, 'Borrowing not found.', 'BORROWING_NOT_FOUND');
    if (lRows[0].status !== 'active') throw new AppError(409, 'Only active borrowings accept transactions.', 'INVALID_STATUS');
    if (pCents > toCents(lRows[0].outstanding_principal)) {
      throw new AppError(400, 'Principal repayment exceeds outstanding principal.', 'OVERPAYMENT_NOT_ALLOWED');
    }

    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO borrowing_transactions
           (borrowing_id, schedule_id, transaction_type, transaction_date, principal_amount, interest_amount, fee_amount, reference_no, status, recorded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
        [borrowingId, scheduleId || null, transactionType, formatDateOnly(transactionDate), fromCents(pCents), fromCents(iCents), fromCents(fCents), String(referenceNo).trim().slice(0, 80), actorId]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Duplicate borrowing transaction reference.', 'DUPLICATE_BORROWING_TX');
      }
      throw err;
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'borrowing_transactions', recordId: ins.insertId, newValue: { borrowing_id: borrowingId, transaction_type: transactionType, reference_no: referenceNo }, ...requestMeta },
      conn
    );
    const [out] = await conn.execute(`SELECT * FROM borrowing_transactions WHERE id = ?`, [ins.insertId]);
    return out[0];
  });
}

async function approveBorrowingTransaction({ txId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [tRows] = await conn.execute(`SELECT * FROM borrowing_transactions WHERE id = ? FOR UPDATE`, [txId]);
    if (tRows.length === 0) throw new AppError(404, 'Borrowing transaction not found.', 'BORROWING_TX_NOT_FOUND');
    const tx = tRows[0];
    if (tx.status !== 'pending_approval') {
      throw new AppError(409, `Borrowing transaction is already '${tx.status}'.`, 'INVALID_STATUS');
    }
    if (Number(tx.recorded_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: recorder cannot approve borrowing transaction.', 'SELF_APPROVAL_BLOCKED');
    }

    const [lRows] = await conn.execute(`SELECT * FROM borrowings WHERE id = ? FOR UPDATE`, [tx.borrowing_id]);
    const loan = lRows[0];
    const map = await resolveAccountIdsByCodeTx(conn, ['2250', '5050']);
    const pCents = toCents(tx.principal_amount);
    const iCents = toCents(tx.interest_amount);
    const fCents = toCents(tx.fee_amount);
    const cashOutCents = pCents + iCents + fCents;

    const lines = [];
    let sourceType = 'loan_repayment';
    if (tx.transaction_type === 'interest_accrual') {
      sourceType = 'loan_interest_accrual';
      lines.push({ accountId: map['5050'], debitAmount: fromCents(iCents), creditAmount: 0, memo: loan.loan_no });
      lines.push({ accountId: map['2250'], debitAmount: 0, creditAmount: fromCents(iCents), memo: loan.loan_no });
    } else {
      if (tx.transaction_type === 'interest_payment') sourceType = 'borrowing_interest_payment';
      if (tx.transaction_type === 'fee_charge') sourceType = 'borrowing_fee';
      if (pCents > 0) lines.push({ accountId: loan.loan_gl_account_id, debitAmount: fromCents(pCents), creditAmount: 0, memo: `Principal ${loan.loan_no}` });
      if (iCents > 0) lines.push({ accountId: map['5050'], debitAmount: fromCents(iCents), creditAmount: 0, memo: `Interest ${loan.loan_no}` });
      if (fCents > 0) lines.push({ accountId: map['5050'], debitAmount: fromCents(fCents), creditAmount: 0, memo: `Fee ${loan.loan_no}` });
      lines.push({ accountId: loan.bank_gl_account_id, debitAmount: 0, creditAmount: fromCents(cashOutCents), memo: tx.reference_no });
    }

    const je = await postJournalEntryTx(conn, {
      entryDate: tx.transaction_date,
      sourceType,
      sourceId: tx.id,
      description: `Borrowing ${tx.transaction_type} ${loan.loan_no} (${tx.reference_no})`,
      lines,
      actorId,
      facilityId: loan.facility_id,
      requestMeta,
    });

    const newOutCents = Math.max(0, toCents(loan.outstanding_principal) - pCents);
    const newAccrIntCents = tx.transaction_type === 'interest_accrual'
      ? toCents(loan.accrued_interest) + iCents
      : Math.max(0, toCents(loan.accrued_interest) - (tx.transaction_type === 'interest_payment' ? Math.min(toCents(loan.accrued_interest), iCents) : 0));
    const newStatus = newOutCents === 0 ? 'settled' : 'active';

    await conn.execute(
      `UPDATE borrowings SET outstanding_principal = ?, accrued_interest = ?, status = ? WHERE id = ?`,
      [fromCents(newOutCents), fromCents(newAccrIntCents), newStatus, loan.id]
    );
    if (tx.schedule_id) {
      await conn.execute(`UPDATE borrowing_repayment_schedules SET status = 'paid' WHERE id = ?`, [tx.schedule_id]);
    }
    await conn.execute(
      `UPDATE borrowing_transactions SET status = 'posted', journal_entry_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [je.id, actorId, tx.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'borrowing_transactions', recordId: tx.id, newValue: { status: 'posted', journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM borrowing_transactions WHERE id = ?`, [tx.id]);
    return updated[0];
  });
}

async function getBorrowingsReconciliation({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('facility_id', effFacIds, params);
  const [[sub]] = await pool.execute(
    `SELECT COUNT(*) AS loan_count,
            COALESCE(SUM(CASE WHEN status IN ('active','settled') THEN outstanding_principal ELSE 0 END), 0) AS total_outstanding_principal,
            COALESCE(SUM(CASE WHEN status IN ('active','settled') THEN accrued_interest ELSE 0 END), 0) AS total_accrued_interest,
            COALESCE(SUM(CASE WHEN status = 'active' THEN current_portion ELSE 0 END), 0) AS current_portion,
            COALESCE(SUM(CASE WHEN status = 'active' THEN non_current_portion ELSE 0 END), 0) AS non_current_portion
     FROM borrowings WHERE 1=1${facSql}`,
    params
  );

  const tb = await accountingService.getTrialBalance({ facilityIds: effFacIds });
  const byCode = Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));
  const glPrincipal = Number((Number(byCode['2200']?.net_balance || 0) + Number(byCode['2500']?.net_balance || 0)).toFixed(2));
  const glInterest = Number(byCode['2250']?.net_balance || 0);
  const subPrincipal = Number(sub?.total_outstanding_principal || 0);
  const subInterest = Number(sub?.total_accrued_interest || 0);

  return {
    loan_count: Number(sub?.loan_count || 0),
    subledger_outstanding_principal: subPrincipal,
    gl_2200_2500_principal: glPrincipal,
    principal_variance: Number((subPrincipal - glPrincipal).toFixed(2)),
    subledger_accrued_interest: subInterest,
    gl_2250_accrued_interest: glInterest,
    current_portion: Number(sub?.current_portion || 0),
    non_current_portion: Number(sub?.non_current_portion || 0),
    is_reconciled: Math.abs(subPrincipal - glPrincipal) < 0.01 && Math.abs(subInterest - glInterest) < 0.01,
  };
}

// ============================================================================
// 5. RELATED-PARTY REGISTER & DISCLOSURES
// ============================================================================

async function listRelatedParties({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('rp.facility_id', effFacIds, params);
  const [parties] = await pool.execute(
    `SELECT rp.*, f.name AS facility_name, u_c.full_name AS created_by_name, u_a.full_name AS approved_by_name
     FROM related_parties rp
     JOIN facilities f ON f.id = rp.facility_id
     LEFT JOIN users u_c ON u_c.id = rp.created_by
     LEFT JOIN users u_a ON u_a.id = rp.approved_by
     WHERE 1=1${facSql}
     ORDER BY rp.id DESC`,
    params
  );

  const txParams = [];
  const txFacSql = facInSql('rpt.facility_id', effFacIds, txParams);
  const [transactions] = await pool.execute(
    `SELECT rpt.*, rp.party_name, rp.relationship_type
     FROM related_party_transactions rpt
     JOIN related_parties rp ON rp.id = rpt.related_party_id
     WHERE 1=1${txFacSql}
     ORDER BY rpt.id DESC`,
    txParams
  );
  return { parties, transactions };
}

async function createRelatedParty({ partyName, relationshipType, approvedClassification = null, facilityId, supportingDocRef = null, actorId, requestMeta = {} }) {
  if (!partyName || !relationshipType || !facilityId) {
    throw new AppError(400, 'party_name, relationship_type, and facility_id are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO related_parties (party_name, relationship_type, approved_classification, facility_id, supporting_doc_ref, status, created_by)
       VALUES (?, ?, ?, ?, ?, 'pending_approval', ?)`,
      [String(partyName).trim().slice(0, 150), relationshipType, approvedClassification || null, Number(facilityId), supportingDocRef || null, actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'related_parties', recordId: ins.insertId, newValue: { party_name: partyName, relationship_type: relationshipType }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM related_parties WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveRelatedParty({ partyId, approvedClassification = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM related_parties WHERE id = ? FOR UPDATE`, [partyId]);
    if (rows.length === 0) throw new AppError(404, 'Related party not found.', 'RELATED_PARTY_NOT_FOUND');
    if (Number(rows[0].created_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: creator cannot approve related-party registration.', 'SELF_APPROVAL_BLOCKED');
    }
    await conn.execute(
      `UPDATE related_parties SET status = 'approved', approved_classification = COALESCE(?, approved_classification), approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [approvedClassification || null, actorId, partyId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'related_parties', recordId: partyId, newValue: { status: 'approved' }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM related_parties WHERE id = ?`, [partyId]);
    return updated[0];
  });
}

async function recordRelatedPartyTransaction({ relatedPartyId, facilityId, transactionDate, transactionRef, transactionType, amount, outstandingBalance = 0, supportingDocRef = null, notes = null, actorId, requestMeta = {} }) {
  const amtCents = toCents(amount);
  if (!relatedPartyId || !facilityId || !transactionDate || !transactionRef || !transactionType || amtCents <= 0) {
    throw new AppError(400, 'related_party_id, facility_id, transaction_date, transaction_ref, transaction_type, and amount (> 0) are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [rp] = await conn.execute(`SELECT id, status FROM related_parties WHERE id = ?`, [relatedPartyId]);
    if (rp.length === 0 || rp[0].status !== 'approved') {
      throw new AppError(409, 'Related party must be approved before recording disclosures.', 'RELATED_PARTY_NOT_APPROVED');
    }
    const [ins] = await conn.execute(
      `INSERT INTO related_party_transactions
         (related_party_id, facility_id, transaction_date, transaction_ref, transaction_type, amount, outstanding_balance, supporting_doc_ref, notes, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
      [relatedPartyId, Number(facilityId), formatDateOnly(transactionDate), String(transactionRef).slice(0, 80), String(transactionType).slice(0, 60), fromCents(amtCents), fromCents(toCents(outstandingBalance || 0)), supportingDocRef || null, notes || null, actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'related_party_transactions', recordId: ins.insertId, newValue: { related_party_id: relatedPartyId, amount: fromCents(amtCents) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM related_party_transactions WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveRelatedPartyTransaction({ txId, status = 'approved', actorId, requestMeta = {} }) {
  if (!['approved', 'rejected'].includes(status)) {
    throw new AppError(400, 'status must be approved or rejected.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM related_party_transactions WHERE id = ? FOR UPDATE`, [txId]);
    if (rows.length === 0) throw new AppError(404, 'Related-party transaction not found.', 'RELATED_PARTY_TX_NOT_FOUND');
    if (rows[0].status !== 'pending_approval') {
      throw new AppError(409, `Transaction is already '${rows[0].status}'.`, 'INVALID_STATUS');
    }
    if (Number(rows[0].created_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: creator cannot approve related-party disclosure.', 'SELF_APPROVAL_BLOCKED');
    }
    await conn.execute(
      `UPDATE related_party_transactions SET status = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [status, actorId, txId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'related_party_transactions', recordId: txId, newValue: { status }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM related_party_transactions WHERE id = ?`, [txId]);
    return updated[0];
  });
}

async function getSubledgerGlReconciliation({ facilityId = null, facilityIds = null } = {}) {
  const [assets, inventory, borrowings] = await Promise.all([
    getFixedAssetReconciliation({ facilityId, facilityIds }),
    getInventoryValuationSummary({ facilityId, facilityIds }),
    getBorrowingsReconciliation({ facilityId, facilityIds }),
  ]);
  return {
    fixed_assets: assets,
    inventory: {
      subledger_valued_total: inventory.subledger_valued_total,
      gl_1200_inventory: inventory.gl_1200_inventory,
      valuation_variance: inventory.valuation_variance,
      unvalued_sku_count: inventory.unvalued_sku_count,
    },
    borrowings,
  };
}

module.exports = {
  getAccountingPolicy,
  upsertAccountingPolicy,
  listFixedAssets,
  registerFixedAsset,
  capitalizeFixedAsset,
  generateDepreciationRun,
  approveDepreciationRun,
  requestAssetDisposal,
  approveAssetDisposal,
  getFixedAssetReconciliation,
  getInventoryValuationSummary,
  recordInventoryValuationEvent,
  approveInventoryValuationEvent,
  listBorrowings,
  createBorrowing,
  approveAndDisburseBorrowing,
  recordBorrowingTransaction,
  approveBorrowingTransaction,
  getBorrowingsReconciliation,
  listRelatedParties,
  createRelatedParty,
  approveRelatedParty,
  recordRelatedPartyTransaction,
  approveRelatedPartyTransaction,
  getSubledgerGlReconciliation,
};
