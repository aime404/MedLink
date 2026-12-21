import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FRONTEND_DIR = path.resolve(import.meta.dirname, '..');

describe('Stage 12B — Facility Configuration & Central Readiness Frontend Contract', () => {
  it('FacilityConfigPage renders 15-domain central readiness badges, store creation, and unpriced services alert', () => {
    const pageSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/pages/FacilityConfigPage.jsx'), 'utf8');
    const svcSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/services/facilityService.js'), 'utf8');
    assert.match(pageSrc, /central_readiness/);
    assert.match(pageSrc, /overall_status/);
    assert.match(pageSrc, /Blocked/);
    assert.match(pageSrc, /Needs Verification/);
    assert.match(pageSrc, /Unpriced Active Services Flagged for Tariff Review/);
    assert.match(pageSrc, /addStore/);
    assert.match(svcSrc, /listStores/);
    assert.match(svcSrc, /createStore/);
    assert.match(svcSrc, /listUnpricedServices/);
    assert.match(svcSrc, /listServicesCatalog/);
    assert.match(svcSrc, /updateStaffSchedule/);
    assert.match(svcSrc, /updateDepartmentService/);
    assert.match(pageSrc, /Tariff Catalogue/);
    assert.match(pageSrc, /Primary \(L1\)/);
    assert.match(pageSrc, /Secondary \(L2\)/);
    assert.match(pageSrc, /Tertiary \(L3\)/);
    assert.match(pageSrc, /toggleWardActive/);
    assert.match(pageSrc, /toggleScheduleActive/);
    assert.match(pageSrc, /toggleStoreActive/);
    assert.match(pageSrc, /saveTariffEdit/);
    assert.match(pageSrc, /Confirm & Save Tariff/);
    assert.match(pageSrc, /saveEntityEdit/);
    assert.match(pageSrc, /tariff_group_id/);

    const insPage = fs.readFileSync(path.join(FRONTEND_DIR, 'src/pages/InsurancePage.jsx'), 'utf8');
    assert.match(insPage, /updateInsurancePlan/);
    assert.match(insPage, /updateCoverageRule/);
  });
});
