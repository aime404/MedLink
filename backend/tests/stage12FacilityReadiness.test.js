const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const facilityService = require('../src/services/facilityConfig.service');
const insuranceEngineService = require('../src/services/insuranceEngine.service');

describe('Stage 12B — Facility Configuration & Readiness Unit Tests', () => {
  it('validates store creation inputs before touching database', async () => {
    await assert.rejects(
      () => facilityService.createStore({ code: '', name: 'Main Pharmacy', actorId: 1 }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );
    await assert.rejects(
      () => facilityService.createStore({ code: 'PH-1', name: 'Main Pharmacy', storeType: 'invalid_type', actorId: 1 }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );
  });

  it('exposes Stage 12B & 12D store, schedule, mapping, tariff-catalog, and insurance-edit helpers', () => {
    assert.equal(typeof facilityService.listStores, 'function');
    assert.equal(typeof facilityService.createStore, 'function');
    assert.equal(typeof facilityService.updateStore, 'function');
    assert.equal(typeof facilityService.updateStaffSchedule, 'function');
    assert.equal(typeof facilityService.updateDepartmentService, 'function');
    assert.equal(typeof facilityService.listServicesCatalog, 'function');
    assert.equal(typeof facilityService.listUnpricedActiveServices, 'function');
    assert.equal(typeof facilityService.getOperationalReadiness, 'function');
    assert.equal(typeof insuranceEngineService.updatePlan, 'function');
    assert.equal(typeof insuranceEngineService.updateCoverageRule, 'function');
  });
});
