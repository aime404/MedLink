const svc = require('../services/requestsRequisitions.service');
const { resolveAppointmentScope } = require('../services/reportScope.service');

function getFacIds(req, perms, explicitFac = null) {
  const scope = resolveAppointmentScope(
    req.user,
    perms,
    explicitFac ?? req.body?.facility_id ?? req.query?.facility_id ?? null,
    req.body?.department_id ?? req.query?.department_id ?? null
  );
  return scope.effectiveFacilityIds;
}

async function listRequests(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.view', 'requests.create', 'requests.approve', 'requests.fulfill']);
    const data = await svc.listInternalRequests({
      facilityId: req.query?.facility_id || null,
      facilityIds,
      departmentId: req.query?.department_id || null,
      status: req.query?.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getRequestDetails(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.view', 'requests.create', 'requests.approve', 'requests.fulfill']);
    const data = await svc.getInternalRequestDetails({ requestId: req.params.id, facilityIds });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createRequest(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.create']);
    const data = await svc.createInternalRequest({
      facilityId: req.body.facility_id || (Array.isArray(facilityIds) && facilityIds[0]) || req.user.primary_facility_id,
      departmentId: req.body.department_id,
      purpose: req.body.purpose,
      requiredDate: req.body.required_date || null,
      comments: req.body.comments || null,
      items: req.body.items || [],
      submitImmediately: Boolean(req.body.submit_immediately),
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function submitRequest(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.create']);
    const data = await svc.submitInternalRequest({ requestId: req.params.id, actorId: req.user.id, facilityIds });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function reviewRequest(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.approve']);
    const data = await svc.reviewInternalRequest({
      requestId: req.params.id,
      action: req.body.action,
      reason: req.body.reason || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function cancelRequest(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.create']);
    const data = await svc.cancelInternalRequest({
      requestId: req.params.id,
      reason: req.body.reason || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function fulfillRequest(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.fulfill']);
    const data = await svc.fulfillInternalRequest({
      requestId: req.params.id,
      lines: req.body.lines || [],
      notes: req.body.notes || null,
      idempotencyKey: req.body.idempotency_key,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createShortageRequisition(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.fulfill', 'procurement.create']);
    const data = await svc.createRequisitionFromShortage({
      internalRequestId: req.params.id,
      priority: req.body.priority || 'normal',
      requiredDeliveryDate: req.body.required_delivery_date || null,
      justification: req.body.justification || null,
      items: req.body.items || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function financeReviewRequisition(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requisitions.finance_review']);
    const data = await svc.financeReviewRequisition({
      prId: req.params.prId,
      status: req.body.status || 'reviewed',
      notes: req.body.notes || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function procurementReviewRequisition(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requisitions.procurement_review']);
    const data = await svc.procurementReviewRequisition({
      prId: req.params.prId,
      notes: req.body.notes || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function mdApproveRequisition(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requisitions.approve', 'procurement.approve']);
    const data = await svc.mdApproveRequisition({
      prId: req.params.prId,
      decision: req.body.decision,
      reason: req.body.reason || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function updatePoSupplierStatus(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['procurement.create', 'procurement.approve']);
    const data = await svc.updatePoSupplierStatus({
      poId: req.params.poId,
      supplierStatus: req.body.supplier_status,
      expectedDeliveryDate: req.body.expected_delivery_date || null,
      supplierNotes: req.body.supplier_notes || null,
      actorId: req.user.id,
      facilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getDashboard(req, res, next) {
  try {
    const facilityIds = getFacIds(req, ['requests.view', 'procurement.view']);
    const data = await svc.getCentralizedDashboard({
      facilityId: req.query?.facility_id || null,
      facilityIds,
      departmentId: req.query?.department_id || null,
      from: req.query?.from || null,
      to: req.query?.to || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listRequests,
  getRequestDetails,
  createRequest,
  submitRequest,
  reviewRequest,
  cancelRequest,
  fulfillRequest,
  createShortageRequisition,
  financeReviewRequisition,
  procurementReviewRequisition,
  mdApproveRequisition,
  updatePoSupplierStatus,
  getDashboard,
};
