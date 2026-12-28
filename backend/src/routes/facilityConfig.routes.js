const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/facilityConfig.controller');

const router = express.Router();

router.get('/profile', authenticateUser, ctrl.getProfile);
router.put('/profile', authenticateUser, requirePermission('facility.manage'), ctrl.upsertProfile);

// Multi-Facility Profiles
router.get('/facilities', authenticateUser, ctrl.listFacilities);
router.post('/facilities', authenticateUser, requirePermission('facility.manage'), ctrl.createFacility);
router.put('/facilities/:id', authenticateUser, requirePermission('facility.manage'), ctrl.updateFacility);

router.get('/locations', authenticateUser, ctrl.listLocations);
router.post('/locations', authenticateUser, requirePermission('facility.manage'), ctrl.createLocation);
router.put('/locations/:id', authenticateUser, requirePermission('facility.manage'), ctrl.updateLocation);

router.get('/wards', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage', 'facility.manage'), ctrl.listWards);
router.post('/wards', authenticateUser, requireAnyPermission('admissions.manage', 'facility.manage'), ctrl.createWard);
router.put('/wards/:id', authenticateUser, requireAnyPermission('admissions.manage', 'facility.manage'), ctrl.updateWard);

router.get('/beds', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage', 'facility.manage'), ctrl.listBeds);
router.post('/beds', authenticateUser, requireAnyPermission('admissions.manage', 'facility.manage'), ctrl.createBed);
router.put('/beds/:id', authenticateUser, requireAnyPermission('admissions.manage', 'facility.manage'), ctrl.updateBed);

// Ward Rooms
router.get('/rooms', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage', 'facility.manage'), ctrl.listRooms);
router.post('/rooms', authenticateUser, requireAnyPermission('admissions.manage', 'facility.manage'), ctrl.createRoom);
router.put('/rooms/:id', authenticateUser, requireAnyPermission('admissions.manage', 'facility.manage'), ctrl.updateRoom);

// Hospital Equipment & Maintenance History
router.get('/equipment', authenticateUser, requireAnyPermission('facility.manage', 'lab.view', 'imaging.view', 'admissions.view', 'reports.view'), ctrl.listEquipment);
router.post('/equipment', authenticateUser, requirePermission('facility.manage'), ctrl.createEquipment);
router.put('/equipment/:id', authenticateUser, requirePermission('facility.manage'), ctrl.updateEquipment);
router.get('/equipment/:id/maintenance', authenticateUser, requireAnyPermission('facility.manage', 'lab.view', 'imaging.view', 'reports.view'), ctrl.listEquipmentMaintenance);
router.post('/equipment/:id/maintenance', authenticateUser, requirePermission('facility.manage'), ctrl.recordEquipmentMaintenance);

// Staff Absences
router.get('/staff-absences', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.view', 'users.view'), ctrl.listStaffAbsences);
router.post('/staff-absences', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.manage'), ctrl.createStaffAbsence);
router.put('/staff-absences/:id', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.manage'), ctrl.updateStaffAbsence);

router.get('/readiness', authenticateUser, requireAnyPermission('facility.manage', 'reports.view', 'admissions.manage'), ctrl.getReadiness);

// Staff & Department Assignments
router.get('/staff-assignments', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.view', 'users.view'), ctrl.listStaffAssignments);
router.post('/staff-assignments', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.manage'), ctrl.createStaffAssignment);
router.put('/staff-assignments/:id', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.manage'), ctrl.updateStaffAssignment);

// Staff Schedules
router.get('/staff-schedules', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.view', 'users.view'), ctrl.listStaffSchedules);
router.post('/staff-schedules', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.manage'), ctrl.createStaffSchedule);
router.put('/staff-schedules/:id', authenticateUser, requireAnyPermission('facility.manage', 'hr.staff.manage'), ctrl.updateStaffSchedule);

// Department & Location Service Availability
router.get('/department-services', authenticateUser, ctrl.listDepartmentServices);
router.post('/department-services', authenticateUser, requireAnyPermission('facility.manage', 'billing.tariffs.manage'), ctrl.upsertDepartmentService);
router.put('/department-services/:id', authenticateUser, requireAnyPermission('facility.manage', 'billing.tariffs.manage'), ctrl.updateDepartmentService);
router.get('/services-catalog', authenticateUser, ctrl.listServicesCatalog);

// Cashier & Payment Method Configuration
router.get('/payment-methods', authenticateUser, ctrl.listPaymentMethods);
router.put('/payment-methods/:id', authenticateUser, requireAnyPermission('facility.manage', 'finance.shifts.manage'), ctrl.updatePaymentMethod);

// Pharmacy & Clinical Stores
router.get('/stores', authenticateUser, requireAnyPermission('facility.manage', 'pharmacy.view', 'inventory.view'), ctrl.listStores);
router.post('/stores', authenticateUser, requireAnyPermission('facility.manage', 'pharmacy.stock.manage'), ctrl.createStore);
router.put('/stores/:id', authenticateUser, requireAnyPermission('facility.manage', 'pharmacy.stock.manage'), ctrl.updateStore);

// Unpriced Active Services Flagging (Tariff Review)
router.get('/unpriced-services', authenticateUser, requireAnyPermission('facility.manage', 'billing.tariffs.manage', 'reports.view'), ctrl.listUnpricedServices);

module.exports = router;
