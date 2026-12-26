const procurement = require('../services/procurement.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function listSuppliers(req, res, next) {
  try {
    const data = await procurement.listSuppliers({ status: req.query.status || null, category: req.query.category || null });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function registerSupplier(req, res, next) {
  try {
    const data = await procurement.registerSupplier({
      vendorCode: req.body?.vendor_code,
      name: req.body?.name,
      phone: req.body?.phone,
      email: req.body?.email,
      taxId: req.body?.tax_id,
      supplierCategory: req.body?.supplier_category,
      supportingDocRef: req.body?.supporting_doc_ref,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listPurchaseRequests(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['procurement.view', 'procurement.create', 'procurement.approve'], req.query.facility_id);
    const data = await procurement.listPurchaseRequests({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createPurchaseRequest(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['procurement.create'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await procurement.createPurchaseRequest({
      facilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      priority: req.body?.priority || 'normal',
      justification: req.body?.justification,
      items: req.body?.items || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function reviewPurchaseRequest(req, res, next) {
  try {
    const prId = parsePositiveInt(req.params.id);
    if (!prId) throw new AppError(400, 'Invalid purchase request ID.', 'VALIDATION_ERROR');
    const data = await procurement.reviewPurchaseRequest({
      prId,
      decision: req.body?.decision,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listPurchaseOrders(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['procurement.view', 'procurement.create', 'procurement.approve', 'procurement.receive'], req.query.facility_id);
    const data = await procurement.listPurchaseOrders({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createPurchaseOrder(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['procurement.create'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await procurement.createPurchaseOrder({
      prId: parsePositiveInt(req.body?.pr_id),
      vendorId: parsePositiveInt(req.body?.vendor_id),
      facilityId,
      storeId: parsePositiveInt(req.body?.store_id),
      orderDate: req.body?.order_date,
      expectedDeliveryDate: req.body?.expected_delivery_date,
      deliveryAddress: req.body?.delivery_address,
      paymentTerms: req.body?.payment_terms,
      items: req.body?.items || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function approvePurchaseOrder(req, res, next) {
  try {
    const poId = parsePositiveInt(req.params.id);
    if (!poId) throw new AppError(400, 'Invalid purchase order ID.', 'VALIDATION_ERROR');
    const data = await procurement.approvePurchaseOrder({
      poId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listGrns(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['procurement.view', 'procurement.receive', 'inventory.view'], req.query.facility_id);
    const data = await procurement.listGrns({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function recordGrn(req, res, next) {
  try {
    const data = await procurement.recordGrn({
      poId: parsePositiveInt(req.body?.po_id),
      receivedDate: req.body?.received_date,
      referenceNo: req.body?.reference_no,
      notes: req.body?.notes,
      items: req.body?.items || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createApBillFromGrn(req, res, next) {
  try {
    const grnId = parsePositiveInt(req.params.id);
    if (!grnId) throw new AppError(400, 'Invalid GRN ID.', 'VALIDATION_ERROR');
    const data = await procurement.createApBillFromGrn({
      grnId,
      billDate: req.body?.bill_date,
      dueDate: req.body?.due_date,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

module.exports = {
  listSuppliers,
  registerSupplier,
  listPurchaseRequests,
  createPurchaseRequest,
  reviewPurchaseRequest,
  listPurchaseOrders,
  createPurchaseOrder,
  approvePurchaseOrder,
  listGrns,
  recordGrn,
  createApBillFromGrn,
};
