const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  validateEnum,
  validatePagination,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const pharmacyService = require('../services/pharmacy.service');

const QUEUE_FILTER_VALUES = ['pending_queue', ...pharmacyService.PRESCRIPTION_STATUSES];

async function getDashboard(req, res, next) {
  try {
    const data = await pharmacyService.getPharmacyDashboard();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listPrescriptions(req, res, next) {
  try {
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

module.exports = {
  getDashboard,
  listPrescriptions,
  getPrescriptionDetail,
  dispensePrescription,
  reverseDispensation,
  cancelPrescription,
  listDispensations,
  listDrugs,
};
