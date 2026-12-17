const facilityService = require('../services/facilityConfig.service');

async function getProfile(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.getFacilityProfile() });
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
      actorId: req.user.id,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listLocations(req, res, next) {
  try {
    res.json({ success: true, data: await facilityService.listLocations({ locationType: req.query.location_type || null }) });
  } catch (err) {
    next(err);
  }
}

async function createLocation(req, res, next) {
  try {
    const data = await facilityService.createLocation({
      locationCode: req.body.location_code,
      name: req.body.name,
      locationType: req.body.location_type,
      departmentId: req.body.department_id ? Number(req.body.department_id) : null,
      roomNumber: req.body.room_number,
      operationalStatus: req.body.operational_status || 'active',
      capacity: req.body.capacity || 1,
      notes: req.body.notes,
      equipmentRef: req.body.equipment_ref || null,
      equipmentVerified: Boolean(req.body.equipment_verified),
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
    res.json({ success: true, data: await facilityService.listWards() });
  } catch (err) {
    next(err);
  }
}

async function createWard(req, res, next) {
  try {
    const data = await facilityService.createWard({
      wardName: req.body.ward_name,
      wardType: req.body.ward_type || 'General',
      departmentId: req.body.department_id ? Number(req.body.department_id) : null,
      isActive: req.body.is_active !== false,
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
    res.json({ success: true, data: await facilityService.listBeds({ wardId: req.query.ward_id || null }) });
  } catch (err) {
    next(err);
  }
}

async function createBed(req, res, next) {
  try {
    const data = await facilityService.createBed({
      wardId: Number(req.body.ward_id),
      bedNumber: req.body.bed_number,
      bedType: req.body.bed_type || 'standard',
      status: req.body.status || 'available',
      dailyRate: req.body.daily_rate || 0,
      notes: req.body.notes,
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
    res.json({ success: true, data: await facilityService.getOperationalReadiness() });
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

module.exports = {
  getProfile,
  upsertProfile,
  listLocations,
  createLocation,
  updateLocation,
  listWards,
  createWard,
  updateWard,
  listBeds,
  createBed,
  updateBed,
  getReadiness,
  listStaffAssignments,
  createStaffAssignment,
  updateStaffAssignment,
  listStaffSchedules,
  createStaffSchedule,
  listDepartmentServices,
  upsertDepartmentService,
  listPaymentMethods,
  updatePaymentMethod,
};
