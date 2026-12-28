const svc = require('../services/pharmacyStageP10.service');
const { resolveReportFacilityScope } = require('../services/reportScope.service');
const { AppError } = require('../middleware/error.middleware');

function reqMeta(req) {
  return {
    ipAddress: req.ip || null,
    userAgent: req.get('user-agent') || null,
  };
}

function resolveFacilityContext(req, requestedFacilityId = null) {
  const scope = resolveReportFacilityScope(
    req.user,
    ['pharmacy.view', 'pharmacy.dispense', 'pharmacy.stock.manage', 'inventory.view', 'inventory.issue', 'requests.view'],
    requestedFacilityId
  );
  const effId = scope.requestedFacilityId || scope.effectiveFacilityId || (scope.allowedFacilityIds?.[0] ?? null);
  return { scope, facilityId: effId, facilityIds: scope.allowedFacilityIds };
}

async function listDrugBatches(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.listDrugBatches({
      drugId: req.query.drug_id || null,
      facilityId,
      status: req.query.status || null,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createDrugBatch(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.body?.facility_id);
    const data = await svc.createDrugBatch({
      drugId: req.body?.drug_id,
      facilityId,
      storeId: req.body?.store_id || null,
      batchNumber: req.body?.batch_number,
      manufacturingDate: req.body?.manufacturing_date || null,
      expiryDate: req.body?.expiry_date,
      supplierVendorId: req.body?.supplier_vendor_id || null,
      unitCost: req.body?.unit_cost ?? null,
      quantity: req.body?.quantity,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Drug batch recorded.', data });
  } catch (err) {
    next(err);
  }
}

async function quarantineOrRecallBatch(req, res, next) {
  try {
    const data = await svc.quarantineOrRecallBatch({
      batchId: req.params.batchId,
      recallType: req.body?.recall_type || 'quarantine',
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Batch quarantined/recalled.', data });
  } catch (err) {
    next(err);
  }
}

async function listDrugRecalls(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.listDrugRecalls({ facilityId, status: req.query.status || null });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function verifyAndDisposeRecall(req, res, next) {
  try {
    const data = await svc.verifyAndDisposeRecall({
      recallId: req.params.recallId,
      decision: req.body?.decision,
      disposalNotes: req.body?.disposal_notes || null,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'Recall disposition verified.', data });
  } catch (err) {
    next(err);
  }
}

async function listControlledDrugLogs(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.listControlledDrugLogs({ drugId: req.query.drug_id || null, facilityId });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createPosSale(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await svc.createPosSale({
      facilityId,
      patientId: req.body?.patient_id || null,
      customerName: req.body?.customer_name || null,
      customerPhone: req.body?.customer_phone || null,
      items: req.body?.items || [],
      discountAmount: req.body?.discount_amount || 0,
      paymentMethod: req.body?.payment_method || 'cash',
      clientRequestId: req.body?.client_request_id || null,
      witnessedBy: req.body?.witnessed_by || null,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'OTC POS sale completed.', data });
  } catch (err) {
    next(err);
  }
}

async function listPosSales(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.listPosSales({ facilityIds, status: req.query.status || null });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function returnPosSale(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req, req.body?.facility_id);
    const data = await svc.returnPosSale({
      saleId: req.params.id,
      reason: req.body?.return_reason || req.body?.reason,
      restockVerified: Boolean(req.body?.restock_verified),
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'POS sale returned and refunded.', data });
  } catch (err) {
    next(err);
  }
}

async function getPharmacyAnalytics(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.getPharmacyAnalyticsDashboard({ facilityIds });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listStockTransfers(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.listStockTransfers({ facilityIds, status: req.query.status || null });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createStockTransfer(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.body?.facility_id);
    const data = await svc.createStockTransfer({
      facilityId,
      fromStoreId: req.body?.from_store_id,
      toStoreId: req.body?.to_store_id,
      toDepartmentId: req.body?.to_department_id || null,
      notes: req.body?.notes || null,
      items: req.body?.items || [],
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Stock transfer requested.', data });
  } catch (err) {
    next(err);
  }
}

async function approveStockTransfer(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req);
    const data = await svc.approveStockTransfer({ transferId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'Stock transfer approved.', data });
  } catch (err) {
    next(err);
  }
}

async function dispatchStockTransfer(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req);
    const data = await svc.dispatchStockTransfer({ transferId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'Stock transfer dispatched.', data });
  } catch (err) {
    next(err);
  }
}

async function receiveStockTransfer(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req);
    const data = await svc.receiveStockTransfer({ transferId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'Stock transfer received.', data });
  } catch (err) {
    next(err);
  }
}

async function listAutoReorderProposals(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req, req.query.facility_id);
    const data = await svc.listAutoReorderProposals({ facilityIds, status: req.query.status || null });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function generateAutoReorderProposals(req, res, next) {
  try {
    const { facilityId } = resolveFacilityContext(req, req.body?.facility_id);
    const data = await svc.generateAutoReorderProposals({ facilityId, actorId: req.user.id, requestMeta: reqMeta(req) });
    res.status(201).json({ success: true, message: 'Auto-reorder proposals generated.', data });
  } catch (err) {
    next(err);
  }
}

async function reviewAutoReorderProposal(req, res, next) {
  try {
    const { facilityIds } = resolveFacilityContext(req);
    const data = await svc.reviewAutoReorderProposal({
      proposalId: req.params.id,
      decision: req.body?.decision,
      departmentId: req.body?.department_id || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'Auto-reorder proposal reviewed.', data });
  } catch (err) {
    next(err);
  }
}

async function verifyPrescriptionQr(req, res, next) {
  try {
    const { pool } = require('../config/db');
    const { verifyPrescriptionQrToken } = require('../utils/prescriptionSignature');
    const [[rx]] = await pool.execute(
      `SELECT p.id, p.prescription_no, p.qr_verification_token, p.digital_signature_hash,
              p.signed_at, p.prescriber_name_snapshot, p.prescriber_license_snapshot,
              p.status, d.name AS drug_name
       FROM prescriptions p
       JOIN drugs d ON d.id = p.drug_id
       WHERE p.id = ?`,
      [Number(req.params.id)]
    );
    if (!rx) throw new AppError(404, 'Prescription not found.', 'PRESCRIPTION_NOT_FOUND');
    const token = req.query.token || req.body?.token || '';
    const valid = verifyPrescriptionQrToken({ prescriptionRow: rx, token });
    res.json({
      success: true,
      data: {
        prescription_id: rx.id,
        prescription_no: rx.prescription_no,
        drug_name: rx.drug_name,
        prescriber_name: rx.prescriber_name_snapshot,
        prescriber_license: rx.prescriber_license_snapshot,
        signed_at: rx.signed_at,
        digital_signature_hash: rx.digital_signature_hash,
        valid,
      },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listDrugBatches,
  createDrugBatch,
  quarantineOrRecallBatch,
  listDrugRecalls,
  verifyAndDisposeRecall,
  listControlledDrugLogs,
  createPosSale,
  listPosSales,
  returnPosSale,
  getPharmacyAnalytics,
  listStockTransfers,
  createStockTransfer,
  approveStockTransfer,
  dispatchStockTransfer,
  receiveStockTransfer,
  listAutoReorderProposals,
  generateAutoReorderProposals,
  reviewAutoReorderProposal,
  verifyPrescriptionQr,
};
