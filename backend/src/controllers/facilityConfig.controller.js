const facilityService = require('../services/facilityConfig.service');
const p8 = require('../services/facilityReadinessP8.service');

async function getProfile(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await facilityService.getFacilityProfile({ facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function upsertProfile(req, res, next) {
  try {
    const data = await facilityService.upsertFacilityProfile({
      code: req.body.code,
      name: req.body.name,
      facilityType: req.body.facility_type || 'hospital',
      registrationNo: req.body.registration_no,
      phone: req.body.phone,
      email: req.body.email,
      address: req.body.address,
      province: req.body.province,
      district: req.body.district,
      defaultTariffLevel: req.body.default_tariff_level || 1,
      operatingStatus: req.body.operating_status || 'open',
      operatingHours: req.body.operating_hours,
      admissionDepositDays: req.body.admission_deposit_days !== undefined ? req.body.admission_deposit_days : undefined,
      admissionDepositServiceId: req.body.admission_deposit_service_id !== undefined ? req.body.admission_deposit_service_id : undefined,
      bedTransferServiceId: req.body.bed_transfer_service_id !== undefined ? req.body.bed_transfer_service_id : undefined,
      isActive: req.body.is_active !== undefined ? Boolean(req.body.is_active) : undefined,
      actorId: req.user.id,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listLocations(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await facilityService.listLocations({ locationType: req.query.location_type || null, facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function createLocation(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await facilityService.createLocation({
      locationCode: req.body.location_code,
      name: req.body.name,
      locationType: req.body.location_type,
      facilityId: req.body.facility_id ? Number(req.body.facility_id) : null,
      departmentId: req.body.department_id ? Number(req.body.department_id) : null,
      roomNumber: req.body.room_number,
      operationalStatus: req.body.operational_status || 'active',
      capacity: req.body.capacity || 1,
      notes: req.body.notes,
      equipmentRef: req.body.equipment_ref || null,
      equipmentVerified: Boolean(req.body.equipment_verified),
      scope,
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateLocation(req, res, next) {
  try {
    const data = await facilityService.updateLocation(Number(req.params.id), req.body, req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listWards(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await facilityService.listWards({ facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function createWard(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await facilityService.createWard({
      wardName: req.body.ward_name,
      wardType: req.body.ward_type || 'General',
      facilityId: req.body.facility_id ? Number(req.body.facility_id) : null,
      departmentId: req.body.department_id ? Number(req.body.department_id) : null,
      isActive: req.body.is_active !== false,
      scope,
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateWard(req, res, next) {
  try {
    const data = await facilityService.updateWard(Number(req.params.id), req.body, req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listBeds(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await facilityService.listBeds({ wardId: req.query.ward_id || null, facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function createBed(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await facilityService.createBed({
      wardId: Number(req.body.ward_id),
      roomId: req.body.room_id ? Number(req.body.room_id) : null,
      bedNumber: req.body.bed_number,
      bedType: req.body.bed_type || 'standard',
      status: req.body.status || 'available',
      dailyRate: req.body.daily_rate || 0,
      notes: req.body.notes,
      scope,
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateBed(req, res, next) {
  try {
    const data = await facilityService.updateBed(Number(req.params.id), req.body, req.user.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getReadiness(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await facilityService.getOperationalReadiness({ facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function listStaffAssignments(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listStaffAssignments({ userId: req.query.user_id || null, departmentId: req.query.department_id || null }) });
  } catch (err) {
    next(err);
  }
}

async function createStaffAssignment(req, res, next) {
  try {
    const data = await facilityService.createStaffAssignment({
      userId: Number(req.body.user_id),
      departmentId: Number(req.body.department_id),
      locationId: req.body.location_id ? Number(req.body.location_id) : null,
      assignmentRole: req.body.assignment_role,
      isPrimary: Boolean(req.body.is_primary),
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateStaffAssignment(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.updateStaffAssignment(Number(req.params.id), req.body, req.user.id) });
  } catch (err) {
    next(err);
  }
}

async function listStaffSchedules(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listStaffSchedules({ userId: req.query.user_id || null, departmentId: req.query.department_id || null }) });
  } catch (err) {
    next(err);
  }
}

async function createStaffSchedule(req, res, next) {
  try {
    const data = await facilityService.createStaffSchedule({
      userId: Number(req.body.user_id),
      departmentId: Number(req.body.department_id),
      locationId: req.body.location_id ? Number(req.body.location_id) : null,
      dayOfWeek: req.body.day_of_week,
      shiftName: req.body.shift_name || 'Day Shift',
      startTime: req.body.start_time,
      endTime: req.body.end_time,
      breakStart: req.body.break_start || null,
      breakEnd: req.body.break_end || null,
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateStaffSchedule(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid schedule ID.', 'VALIDATION_ERROR');
    res.json({ success: true, data: await facilityService.updateStaffSchedule(id, req.body || {}, req.user.id) });
  } catch (err) {
    next(err);
  }
}

async function listDepartmentServices(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listDepartmentServices({ departmentId: req.query.department_id || null }) });
  } catch (err) {
    next(err);
  }
}

async function upsertDepartmentService(req, res, next) {
  try {
    const data = await facilityService.upsertDepartmentService({
      departmentId: Number(req.body.department_id),
      serviceId: Number(req.body.service_id),
      locationId: req.body.location_id ? Number(req.body.location_id) : null,
      isActive: req.body.is_active !== false,
      actorId: req.user.id,
    });
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listPaymentMethods(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listPaymentMethodConfigs() });
  } catch (err) {
    next(err);
  }
}

async function updatePaymentMethod(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.updatePaymentMethodConfig(Number(req.params.id), req.body, req.user.id) });
  } catch (err) {
    next(err);
  }
}

async function listStores(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listStores() });
  } catch (err) {
    next(err);
  }
}

async function createStore(req, res, next) {
  try {
    const b = req.body || {};
    const data = await facilityService.createStore({
      code: b.code,
      name: b.name,
      storeType: b.store_type || 'pharmacy',
      facilityId: b.facility_id ? Number(b.facility_id) : null,
      departmentId: b.department_id ? Number(b.department_id) : null,
      isActive: b.is_active !== false,
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateStore(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid store ID.', 'VALIDATION_ERROR');
    res.json({ success: true, data: await facilityService.updateStore(id, req.body || {}, req.user.id) });
  } catch (err) {
    next(err);
  }
}

async function updateDepartmentService(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid mapping ID.', 'VALIDATION_ERROR');
    res.json({ success: true, data: await facilityService.updateDepartmentService(id, req.body || {}, req.user.id) });
  } catch (err) {
    next(err);
  }
}

async function listServicesCatalog(req, res, next) {
  try {
    const data = await facilityService.listServicesCatalog({
      search: req.query.search || null,
      serviceType: req.query.service_type || null,
      missingPricesOnly: req.query.missing_prices_only === 'true' || req.query.missing_prices_only === '1',
      tariffGroupId: req.query.tariff_group_id || 1,
      page: req.query.page || 1,
      limit: req.query.limit || 25,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listUnpricedServices(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listUnpricedActiveServices({ limit: req.query.limit }) });
  } catch (err) {
    next(err);
  }
}

// ==================== STAGE P8 HANDLERS ====================

async function listFacilities(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await p8.listFacilities({ scope }) });
  } catch (err) {
    next(err);
  }
}

async function createFacility(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, null);
    if (!scope.consolidated && scope.allowedFacilityIds !== null) {
      return res.status(403).json({ success: false, message: 'Organization-wide permission required to create a new facility.' });
    }
    const data = await p8.createFacility(req.body, req.user.id);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateFacility(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.params.id);
    const data = await p8.updateFacility(Number(req.params.id), req.body, req.user.id, scope);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listRooms(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await p8.listRooms({ wardId: req.query.ward_id || null, facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function createRoom(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await p8.createRoom(req.body, req.user.id, scope);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateRoom(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await p8.updateRoom(Number(req.params.id), req.body, req.user.id, scope);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listEquipment(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({
      success: true,
      data: await p8.listEquipment({
        facilityId: req.query.facility_id ? Number(req.query.facility_id) : null,
        departmentId: req.query.department_id ? Number(req.query.department_id) : null,
        locationId: req.query.location_id ? Number(req.query.location_id) : null,
        operationalStatus: req.query.operational_status || null,
        scope,
      }),
    });
  } catch (err) {
    next(err);
  }
}

async function createEquipment(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await p8.createEquipment(req.body, req.user.id, scope);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateEquipment(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await p8.updateEquipment(Number(req.params.id), req.body, req.user.id, scope);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listEquipmentMaintenance(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, null);
    res.json({ success: true, data: await p8.listEquipmentMaintenance(Number(req.params.id), scope) });
  } catch (err) {
    next(err);
  }
}

async function recordEquipmentMaintenance(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, null);
    const data = await p8.recordEquipmentMaintenance(Number(req.params.id), req.body, req.user.id, scope);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listStaffAbsences(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.query.facility_id || null);
    res.json({ success: true, data: await p8.listStaffAbsences({ facilityId: req.query.facility_id ? Number(req.query.facility_id) : null, userId: req.query.user_id ? Number(req.query.user_id) : null, scope }) });
  } catch (err) {
    next(err);
  }
}

async function createStaffAbsence(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, req.body.facility_id || null);
    const data = await p8.createStaffAbsence(req.body, req.user.id, scope);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateStaffAbsence(req, res, next) {
  try {
    const scope = p8.resolveConfigFacilityScope(req.user, null);
    const data = await p8.updateStaffAbsence(Number(req.params.id), req.body, req.user.id, scope);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getProfile,
  upsertProfile,
  listFacilities,
  createFacility,
  updateFacility,
  listLocations,
  createLocation,
  updateLocation,
  listWards,
  createWard,
  updateWard,
  listRooms,
  createRoom,
  updateRoom,
  listBeds,
  createBed,
  updateBed,
  listEquipment,
  createEquipment,
  updateEquipment,
  listEquipmentMaintenance,
  recordEquipmentMaintenance,
  getReadiness,
  listStaffAssignments,
  createStaffAssignment,
  updateStaffAssignment,
  listStaffSchedules,
  createStaffSchedule,
  updateStaffSchedule,
  listStaffAbsences,
  createStaffAbsence,
  updateStaffAbsence,
  listDepartmentServices,
  upsertDepartmentService,
  updateDepartmentService,
  listPaymentMethods,
  updatePaymentMethod,
  listStores,
  createStore,
  updateStore,
  listServicesCatalog,
  listUnpricedServices,
};
