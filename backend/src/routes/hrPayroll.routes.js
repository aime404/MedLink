const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/hrPayroll.controller');

const router = express.Router();

// Self-service (own profile, leave balances, payslips)
router.get('/me', authenticateUser, requireAnyPermission('hr.self.view', 'hr.staff.view', 'payroll.view'), ctrl.getMyHrSummary);

// Employees & Contracts
router.get('/employees', authenticateUser, requireAnyPermission('hr.staff.view', 'hr.staff.manage', 'payroll.view'), ctrl.listEmployees);
router.post('/employees', authenticateUser, requirePermission('hr.staff.manage'), ctrl.registerEmployee);
router.post('/employees/:id/contracts', authenticateUser, requirePermission('hr.staff.manage'), ctrl.createContract);
router.put('/employees/:id/payroll-config', authenticateUser, requirePermission('payroll.prepare'), ctrl.upsertEmployeePayrollConfig);

// Attendance
router.get('/attendance', authenticateUser, requireAnyPermission('hr.staff.view', 'hr.staff.manage'), ctrl.listAttendance);
router.post('/attendance', authenticateUser, requireAnyPermission('hr.staff.manage', 'hr.self.view'), ctrl.recordAttendance);
router.patch('/attendance/:id/correct', authenticateUser, requirePermission('hr.approve'), ctrl.correctAttendance);

// Leave
router.get('/leave-types', authenticateUser, requireAnyPermission('hr.self.view', 'hr.staff.view'), ctrl.listLeaveTypes);
router.get('/leave-requests', authenticateUser, requireAnyPermission('hr.staff.view', 'hr.staff.manage', 'hr.approve'), ctrl.listLeaveRequests);
router.post('/leave-requests', authenticateUser, requireAnyPermission('hr.self.view', 'hr.staff.manage'), ctrl.applyLeave);
router.post('/leave-requests/:id/review', authenticateUser, requirePermission('hr.approve'), ctrl.reviewLeave);

// Payroll
router.get('/payroll/statutory-rules', authenticateUser, requireAnyPermission('payroll.view', 'payroll.prepare', 'payroll.approve'), ctrl.listStatutoryRules);
router.post('/payroll/statutory-rules', authenticateUser, requirePermission('payroll.approve'), ctrl.upsertStatutoryRule);
router.get('/payroll/periods', authenticateUser, requireAnyPermission('payroll.view', 'payroll.prepare'), ctrl.listPayrollPeriods);
router.post('/payroll/periods', authenticateUser, requirePermission('payroll.prepare'), ctrl.createPayrollPeriod);
router.get('/payroll/runs', authenticateUser, requireAnyPermission('payroll.view', 'payroll.prepare', 'payroll.approve', 'payroll.pay'), ctrl.listPayrollRuns);
router.get('/payroll/runs/:id', authenticateUser, requireAnyPermission('payroll.view', 'payroll.prepare', 'payroll.approve', 'payroll.pay'), ctrl.getPayrollRunDetail);
router.post('/payroll/runs', authenticateUser, requirePermission('payroll.prepare'), ctrl.preparePayrollRun);
router.post('/payroll/runs/:id/approve', authenticateUser, requirePermission('payroll.approve'), ctrl.approvePayrollRun);
router.post('/payroll/runs/:id/pay', authenticateUser, requirePermission('payroll.pay'), ctrl.payPayrollRun);

module.exports = router;
