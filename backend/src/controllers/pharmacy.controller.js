const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  validateEnum,
  validatePagination,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const {
  resolveAppointmentScope,
  assertPrescriptionFacilityScope,
  assertDispensationFacilityScope,
} = require('../services/reportScope.service');
const pharmacyService = require('../services/pharmacy.service');

const QUEUE_FILTER_VALUES = ['pending_queue', ...pharmacyService.PRESCRIPTION_STATUSES];

async function getDashboard(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    const data = await pharmacyService.getPharmacyDashboard({
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listPrescriptions(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let status = null;
    if (req.query.status !== undefined && req.query.status !== '') {
      status = validateEnum(req.query.status, QUEUE_FILTER_VALUES);
      if (!status) {
        throw new AppError(400, 'Invalid prescription status filter.', 'VALIDATION_ERROR');
      }
    }

    let visitId = null;
    if (req.query.visit_id !== undefined && req.query.visit_id !== '') {
      visitId = parsePositiveInt(req.query.visit_id);
      if (!visitId) {
        throw new AppError(400, 'Invalid visit_id filter.', 'VALIDATION_ERROR');
      }
    }

    let patientId = null;
    if (req.query.patient_id !== undefined && req.query.patient_id !== '') {
      patientId = parsePositiveInt(req.query.patient_id);
      if (!patientId) {
        throw new AppError(400, 'Invalid patient_id filter.', 'VALIDATION_ERROR');
      }
    }

    const data = await pharmacyService.listPharmacyPrescriptions({
      search,
      status,
      visitId,
      patientId,
      facilityIds: scope.effectiveFacilityIds,
      page,
      limit,
    });

    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPrescriptionDetail(req, res, next) {
  try {
    const prescriptionId = parsePositiveInt(req.params.id);
    if (!prescriptionId) {
      throw new AppError(400, 'Invalid prescription ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertPrescriptionFacilityScope(pool, prescriptionId, scope.effectiveFacilityIds);

    const data = await pharmacyService.getPrescriptionDetail(prescriptionId);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function dispensePrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveInt(req.params.id);
    if (!prescriptionId) {
      throw new AppError(400, 'Invalid prescription ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPrescriptionFacilityScope(pool, prescriptionId, scope.effectiveFacilityIds);

    const body = req.body || {};
    const quantityDispensed = parsePositiveInt(body.quantity_dispensed);
    if (!quantityDispensed || quantityDispensed > 100000) {
      throw new AppError(
        400,
        'quantity_dispensed must be a positive integer between 1 and 100,000.',
        'VALIDATION_ERROR'
      );
    }

    const batchNumber = sanitizeString(body.batch_number, { maxLength: 64 }) || null;
    const notes = sanitizeString(body.notes, { maxLength: 255 }) || null;

    let clientRequestId = null;
    if (body.client_request_id !== undefined && body.client_request_id !== null && String(body.client_request_id).trim() !== '') {
      clientRequestId = sanitizeString(body.client_request_id, { maxLength: 64 });
      if (!clientRequestId || clientRequestId.length < 4) {
        throw new AppError(
          400,
          'client_request_id must be 4 to 64 characters when provided.',
          'VALIDATION_ERROR'
        );
      }
    }

    const data = await pharmacyService.dispensePrescription({
      prescriptionId,
      quantityDispensed,
      batchNumber,
      notes,
      clientRequestId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      message:
        data.dispensation?.dispense_type === 'full'
          ? 'Medication dispensed completely.'
          : 'Partial medication dispensing recorded.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function reverseDispensation(req, res, next) {
  try {
    const dispensationId = parsePositiveInt(req.params.id);
    if (!dispensationId) {
      throw new AppError(400, 'Invalid dispensation ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertDispensationFacilityScope(pool, dispensationId, scope.effectiveFacilityIds);

    const body = req.body || {};
    const reason = sanitizeString(body.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(
        400,
        'A reversal reason (3–255 characters) is required for audit accountability.',
        'VALIDATION_ERROR'
      );
    }

    const data = await pharmacyService.reverseDispensation({
      dispensationId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Dispensing transaction reversed cleanly.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function listDispensations(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let status = null;
    if (req.query.status !== undefined && req.query.status !== '') {
      status = validateEnum(req.query.status, pharmacyService.DISPENSATION_STATUSES);
      if (!status) {
        throw new AppError(400, 'Invalid dispensation status filter.', 'VALIDATION_ERROR');
      }
    }

    let dispenseType = null;
    if (req.query.dispense_type !== undefined && req.query.dispense_type !== '') {
      dispenseType = validateEnum(req.query.dispense_type, pharmacyService.DISPENSE_TYPES);
      if (!dispenseType) {
        throw new AppError(400, 'Invalid dispense_type filter.', 'VALIDATION_ERROR');
      }
    }

    const data = await pharmacyService.listDispensations({
      search,
      status,
      dispenseType,
      facilityIds: scope.effectiveFacilityIds,
      page,
      limit,
    });

    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function cancelPrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveInt(req.params.id);
    if (!prescriptionId) {
      throw new AppError(400, 'Invalid prescription ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPrescriptionFacilityScope(pool, prescriptionId, scope.effectiveFacilityIds);

    const body = req.body || {};
    const reason = sanitizeString(body.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(
        400,
        'A rejection or cancellation reason (3–255 characters) is required.',
        'VALIDATION_ERROR'
      );
    }

    const data = await pharmacyService.cancelPrescriptionByPharmacist({
      prescriptionId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Prescription rejected/cancelled cleanly.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function listDrugs(req, res, next) {
  try {
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    const data = await pharmacyService.listDrugsInventory({ search });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listStockMovements(req, res, next) {
  try {
    const data = await pharmacyService.listStockMovements({
      drugId: req.query.drug_id || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function adjustStock(req, res, next) {
  try {
    const data = await pharmacyService.adjustDrugStock({
      drugId: Number(req.params.id),
      movementType: req.body.movement_type || 'restock',
      quantityDelta: req.body.quantity_delta ?? req.body.quantity_change,
      batchNumber: req.body.batch_number,
      expiryDate: req.body.expiry_date,
      reason: req.body.reason,
      actorId: req.user.id,
      req,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function substitutePrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveInt(req.params.id);
    if (!prescriptionId) {
      throw new AppError(400, 'Invalid prescription ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPrescriptionFacilityScope(pool, prescriptionId, scope.effectiveFacilityIds);

    const data = await pharmacyService.substitutePrescriptionDrug({
      prescriptionId,
      substituteDrugId: Number(req.body.substitute_drug_id),
      reason: req.body.reason,
      protocolRef: req.body.protocol_ref,
      actorId: req.user.id,
      req,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createDrug(req, res, next) {
  try {
    const data = await pharmacyService.createDrugInventoryItem({
      code: req.body.code,
      name: req.body.name,
      unit: req.body.unit || 'tablet',
      unitPrice: req.body.unit_price || 0,
      stockQty: req.body.stock_qty || 0,
      batchNumber: req.body.batch_number,
      expiryDate: req.body.expiry_date,
      reorderLevel: req.body.reorder_level || 10,
      actorId: req.user.id,
      req,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function updateDrug(req, res, next) {
  try {
    const data = await pharmacyService.updateDrugInventoryItem(Number(req.params.id), req.body, req.user.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getDashboard,
  listPrescriptions,
  getPrescriptionDetail,
  dispensePrescription,
  reverseDispensation,
  cancelPrescription,
  listDispensations,
  listDrugs,
  listStockMovements,
  adjustStock,
  substitutePrescription,
  createDrug,
  updateDrug,
};
