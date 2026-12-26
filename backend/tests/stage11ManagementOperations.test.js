const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateAndNormalizeFilters } = require('../src/services/managementOperations.service');
const mgmtController = require('../src/controllers/managementOperations.controller');

describe('Stage 11 — Management Operations Service & RBAC Unit Tests', () => {
  it('validates date ranges, granularity, and positive integer facility/department filters', () => {
    const valid = validateAndNormalizeFilters({
      from: '2026-12-01',
      to: '2026-12-21',
      granularity: 'weekly',
      facilityId: '2',
      departmentId: '5',
    });
    assert.deepEqual(valid, {
      from: '2026-12-01',
      to: '2026-12-21',
      granularity: 'weekly',
      facilityId: 2,
      facilityIds: [2],
      departmentId: 5,
      departmentIds: [5],
    });

    assert.throws(
      () => validateAndNormalizeFilters({ from: '2026-12-22', to: '2026-12-01' }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );
    assert.throws(
      () => validateAndNormalizeFilters({ from: 'not-a-date' }),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => validateAndNormalizeFilters({ granularity: 'hourly' }),
      (err) => err.statusCode === 400
    );
    assert.throws(
      () => validateAndNormalizeFilters({ departmentId: '-1' }),
      (err) => err.statusCode === 400
    );
  });

  it('enforces department_head department scoping and rejects unassigned department requests', () => {
    assert.throws(
      () => validateAndNormalizeFilters({ departmentId: 9, allowedDepartmentIds: [3, 4] }),
      (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
    );
    const scoped = validateAndNormalizeFilters({ allowedDepartmentIds: [3, 4] });
    assert.deepEqual(scoped.departmentIds, [3, 4]);
  });

  it('blocks unauthorized roles (doctor, inventory_manager, ward_staff) and limits hr_manager from departments/export', async () => {
    const callCtrl = async (fn, user, query = {}) => {
      let nextErr = null;
      await fn({ user, query }, { json: () => {}, status: () => ({ send: () => {} }), setHeader: () => {} }, (err) => {
        nextErr = err;
      });
      return nextErr;
    };

    const docErr = await callCtrl(mgmtController.getOverview, { id: 10, role: 'doctor', permissions: ['consultations.view'] });
    assert.equal(docErr?.statusCode, 403);

    const invErr = await callCtrl(mgmtController.getOverview, { id: 11, role: 'inventory_manager', permissions: ['reports.view', 'inventory.view'] });
    assert.equal(invErr?.statusCode, 403);

    const wardErr = await callCtrl(mgmtController.getResources, { id: 12, role: 'ward_staff', permissions: ['admissions.manage'] });
    assert.equal(wardErr?.statusCode, 403);

    const hrDeptErr = await callCtrl(mgmtController.getDepartments, { id: 13, role: 'hr_manager', permissions: ['reports.view', 'hr.staff.view'] });
    assert.equal(hrDeptErr?.statusCode, 403);

    const hrExportErr = await callCtrl(mgmtController.exportReport, { id: 13, role: 'hr_manager', permissions: ['reports.view', 'hr.staff.view'] });
    assert.equal(hrExportErr?.statusCode, 403);
  });
});
