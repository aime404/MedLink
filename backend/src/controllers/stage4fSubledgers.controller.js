const stage4f = require('../services/stage4fSubledgers.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function extractRequestMeta(req) {
  return {
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'] || null,
  };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function getAccountingPolicy(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.reports.view', 'finance.expenses.manage', 'finance.approve'], req.query.facility_id);
    const data = await stage4f.getAccountingPolicy({ facilityId: scope.effectiveFacilityId });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function upsertAccountingPolicy(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.approve'], req.body?.facility_id);
    const data = await stage4f.upsertAccountingPolicy({
      facilityId: scope.effectiveFacilityId,
      capitalizationThreshold: req.body?.capitalization_threshold,
      defaultDepreciationMethod: req.body?.default_depreciation_method,
      inventoryCostingMethod: req.body?.inventory_costing_method,
      interestCashFlowClassification: req.body?.interest_cash_flow_classification || 'operating',
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Accounting policy saved.', data });
  } catch (err) {
    return next(err);
  }
}

async function listFixedAssets(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['assets.view', 'finance.reports.view', 'finance.approve'], req.query.facility_id);
    const data = await stage4f.listFixedAssets({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function registerFixedAsset(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['assets.manage', 'finance.expenses.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await stage4f.registerFixedAsset({
      assetCode: req.body?.asset_code,
      assetName: req.body?.asset_name,
      assetClassification: req.body?.asset_classification,
      serialNumber: req.body?.serial_number,
      description: req.body?.description,
      supplierVendorId: parsePositiveInt(req.body?.supplier_vendor_id),
      acquisitionSourceType: req.body?.acquisition_source_type || 'supplier_invoice',
      acquisitionReference: req.body?.acquisition_reference,
      apBillId: parsePositiveInt(req.body?.ap_bill_id),
      purchaseDate: req.body?.purchase_date,
      acquisitionCost: req.body?.acquisition_cost,
      facilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      locationText: req.body?.location_text,
      custodianUserId: parsePositiveInt(req.body?.custodian_user_id),
      supportingDocRef: req.body?.supporting_doc_ref,
      depreciationMethod: req.body?.depreciation_method || 'straight_line',
      usefulLifeMonths: req.body?.useful_life_months,
      residualValue: req.body?.residual_value || 0,
      depreciationStartDate: req.body?.depreciation_start_date,
      depreciationFrequency: req.body?.depreciation_frequency || 'monthly',
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Fixed asset registered as draft.', data });
  } catch (err) {
    return next(err);
  }
}

async function capitalizeFixedAsset(req, res, next) {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) throw new AppError(400, 'Invalid asset ID.', 'VALIDATION_ERROR');
    const data = await stage4f.capitalizeFixedAsset({
      assetId,
      capitalizationDate: req.body?.capitalization_date,
      creditAccountCode: req.body?.credit_account_code || '2010',
      creditAccountId: parsePositiveInt(req.body?.credit_account_id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Asset capitalized and posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function generateDepreciationRun(req, res, next) {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) throw new AppError(400, 'Invalid asset ID.', 'VALIDATION_ERROR');
    const data = await stage4f.generateDepreciationRun({
      assetId,
      periodKey: req.body?.period_key,
      periodStart: req.body?.period_start,
      periodEnd: req.body?.period_end,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Depreciation run prepared for approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveDepreciationRun(req, res, next) {
  try {
    const runId = parsePositiveInt(req.params.runId);
    if (!runId) throw new AppError(400, 'Invalid depreciation run ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveDepreciationRun({
      runId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Depreciation run posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function requestAssetDisposal(req, res, next) {
  try {
    const assetId = parsePositiveInt(req.params.id);
    if (!assetId) throw new AppError(400, 'Invalid asset ID.', 'VALIDATION_ERROR');
    const data = await stage4f.requestAssetDisposal({
      assetId,
      disposalType: req.body?.disposal_type || 'sale',
      disposalDate: req.body?.disposal_date,
      reason: req.body?.reason,
      supportingDocRef: req.body?.supporting_doc_ref,
      proceedsAmount: req.body?.proceeds_amount || 0,
      proceedsAccountId: parsePositiveInt(req.body?.proceeds_account_id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Asset disposal submitted for approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveAssetDisposal(req, res, next) {
  try {
    const disposalId = parsePositiveInt(req.params.disposalId);
    if (!disposalId) throw new AppError(400, 'Invalid disposal ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveAssetDisposal({
      disposalId,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Asset disposal approved and posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function getInventoryValuationSummary(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['inventory.view', 'finance.reports.view', 'finance.approve'], req.query.facility_id);
    const data = await stage4f.getInventoryValuationSummary({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordInventoryValuationEvent(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['inventory.issue', 'finance.expenses.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await stage4f.recordInventoryValuationEvent({
      facilityId,
      storeId: parsePositiveInt(req.body?.store_id),
      itemCategory: req.body?.item_category || 'consumable',
      drugId: parsePositiveInt(req.body?.drug_id),
      consumableItemId: parsePositiveInt(req.body?.consumable_item_id),
      eventType: req.body?.event_type,
      referenceType: req.body?.reference_type,
      referenceId: parsePositiveInt(req.body?.reference_id),
      quantityDelta: req.body?.quantity_delta,
      unitCost: req.body?.unit_cost,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Inventory valuation event recorded.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveInventoryValuationEvent(req, res, next) {
  try {
    const eventId = parsePositiveInt(req.params.id);
    if (!eventId) throw new AppError(400, 'Invalid valuation event ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveInventoryValuationEvent({
      eventId,
      offsetAccountCode: req.body?.offset_account_code || null,
      offsetAccountId: parsePositiveInt(req.body?.offset_account_id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Inventory valuation event posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function listBorrowings(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.reports.view', 'finance.approve', 'finance.expenses.manage'], req.query.facility_id);
    const data = await stage4f.listBorrowings({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createBorrowing(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.expenses.manage', 'finance.approve'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await stage4f.createBorrowing({
      loanNo: req.body?.loan_no,
      lenderName: req.body?.lender_name,
      facilityId,
      originalPrincipal: req.body?.original_principal,
      currency: req.body?.currency || 'RWF',
      agreementDate: req.body?.agreement_date,
      disbursementDate: req.body?.disbursement_date,
      maturityDate: req.body?.maturity_date,
      interestRateAnnual: req.body?.interest_rate_annual,
      interestTerms: req.body?.interest_terms,
      liabilityClassification: req.body?.liability_classification || 'non_current',
      currentPortion: req.body?.current_portion || 0,
      nonCurrentPortion: req.body?.non_current_portion,
      supportingDocRef: req.body?.supporting_doc_ref,
      schedules: req.body?.schedules || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Borrowing recorded as draft.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveAndDisburseBorrowing(req, res, next) {
  try {
    const borrowingId = parsePositiveInt(req.params.id);
    if (!borrowingId) throw new AppError(400, 'Invalid borrowing ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveAndDisburseBorrowing({
      borrowingId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Borrowing approved and disbursed to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function recordBorrowingTransaction(req, res, next) {
  try {
    const borrowingId = parsePositiveInt(req.params.id);
    if (!borrowingId) throw new AppError(400, 'Invalid borrowing ID.', 'VALIDATION_ERROR');
    const data = await stage4f.recordBorrowingTransaction({
      borrowingId,
      scheduleId: parsePositiveInt(req.body?.schedule_id),
      transactionType: req.body?.transaction_type,
      transactionDate: req.body?.transaction_date,
      principalAmount: req.body?.principal_amount || 0,
      interestAmount: req.body?.interest_amount || 0,
      feeAmount: req.body?.fee_amount || 0,
      referenceNo: req.body?.reference_no,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Borrowing transaction submitted for approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveBorrowingTransaction(req, res, next) {
  try {
    const txId = parsePositiveInt(req.params.txId);
    if (!txId) throw new AppError(400, 'Invalid borrowing transaction ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveBorrowingTransaction({
      txId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Borrowing transaction approved and posted to GL.', data });
  } catch (err) {
    return next(err);
  }
}

async function listRelatedParties(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.reports.view', 'finance.approve', 'finance.notes.view'], req.query.facility_id);
    const data = await stage4f.listRelatedParties({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createRelatedParty(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.expenses.manage', 'finance.notes.edit', 'finance.approve'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await stage4f.createRelatedParty({
      partyName: req.body?.party_name,
      relationshipType: req.body?.relationship_type,
      approvedClassification: req.body?.approved_classification,
      facilityId,
      supportingDocRef: req.body?.supporting_doc_ref,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Related party submitted for approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveRelatedParty(req, res, next) {
  try {
    const partyId = parsePositiveInt(req.params.id);
    if (!partyId) throw new AppError(400, 'Invalid related party ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveRelatedParty({
      partyId,
      approvedClassification: req.body?.approved_classification,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Related party approved.', data });
  } catch (err) {
    return next(err);
  }
}

async function recordRelatedPartyTransaction(req, res, next) {
  try {
    const relatedPartyId = parsePositiveInt(req.params.id);
    if (!relatedPartyId) throw new AppError(400, 'Invalid related party ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['finance.expenses.manage', 'finance.notes.edit', 'finance.approve'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await stage4f.recordRelatedPartyTransaction({
      relatedPartyId,
      facilityId,
      transactionDate: req.body?.transaction_date,
      transactionRef: req.body?.transaction_ref,
      transactionType: req.body?.transaction_type,
      amount: req.body?.amount,
      outstandingBalance: req.body?.outstanding_balance || 0,
      supportingDocRef: req.body?.supporting_doc_ref,
      notes: req.body?.notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Related-party disclosure submitted for approval.', data });
  } catch (err) {
    return next(err);
  }
}

async function approveRelatedPartyTransaction(req, res, next) {
  try {
    const txId = parsePositiveInt(req.params.txId);
    if (!txId) throw new AppError(400, 'Invalid transaction ID.', 'VALIDATION_ERROR');
    const data = await stage4f.approveRelatedPartyTransaction({
      txId,
      status: req.body?.status || 'approved',
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Related-party disclosure reviewed.', data });
  } catch (err) {
    return next(err);
  }
}

async function getSubledgerGlReconciliation(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.reports.view', 'finance.approve'], req.query.facility_id);
    const data = await stage4f.getSubledgerGlReconciliation({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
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
  getInventoryValuationSummary,
  recordInventoryValuationEvent,
  approveInventoryValuationEvent,
  listBorrowings,
  createBorrowing,
  approveAndDisburseBorrowing,
  recordBorrowingTransaction,
  approveBorrowingTransaction,
  listRelatedParties,
  createRelatedParty,
  approveRelatedParty,
  recordRelatedPartyTransaction,
  approveRelatedPartyTransaction,
  getSubledgerGlReconciliation,
};
