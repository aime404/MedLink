import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Stage 10 — Management Finance Dashboards Frontend Contract & RBAC', () => {
  it('FinancialOverviewPage includes all 4 management tabs, aging buckets, reconciliation status, and role guards', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/pages/FinancialOverviewPage.jsx'), 'utf8');
    assert.match(src, /getManagementFinanceOverview/);
    assert.match(src, /getManagementPatientAr/);
    assert.match(src, /getManagementInsuranceReceivables/);
    assert.match(src, /getManagementCashierPerformance/);
    assert.match(src, /canViewMgmtOverview\s*=\s*hasAnyPermission\(user,\s*\[\s*'finance\.reports\.view'\s*,\s*'finance\.approve'\s*,\s*'billing\.manage'\s*\]\)/);
    assert.match(src, /canViewPatientAr\s*=\s*hasAnyPermission\(user,\s*\[\s*'finance\.patient_ar\.view'\s*,\s*'finance\.approve'\s*,\s*'billing\.manage'\s*\]\)/);
    assert.match(src, /canViewAllCashiers\s*=\s*hasAnyPermission\(user,\s*\[\s*'finance\.cashier_reports\.view'\s*,\s*'finance\.approve'\s*,\s*'billing\.manage'\s*\]\)/);
    assert.match(src, /canViewCashierPerf\s*=\s*canViewAllCashiers\s*\|\|\s*hasAnyPermission\(user,\s*\[\s*'finance\.payments\.collect'\s*,\s*'finance\.shifts\.manage'\s*\]\)/);
    assert.doesNotMatch(src, /'reports\.view'/);
    assert.match(src, /1–30 Days/);
    assert.match(src, /31–60 Days/);
    assert.match(src, /61–90 Days/);
    assert.match(src, /> 90 Days/);
    assert.match(src, /GL &amp; Operational Reconciliation Status/);
  });

  it('navigation.js and AppRoutes.jsx allow authorized finance & management roles onto /admin/finance', () => {
    const navSrc = fs.readFileSync(path.resolve(__dirname, '../src/app/navigation.js'), 'utf8');
    const routeSrc = fs.readFileSync(path.resolve(__dirname, '../src/routes/AppRoutes.jsx'), 'utf8');
    const svcSrc = fs.readFileSync(path.resolve(__dirname, '../src/services/financeService.js'), 'utf8');

    assert.match(navSrc, /path:\s*'\/admin\/finance'[\s\S]*anyPermissions:\s*\['finance\.reports\.view',\s*'finance\.approve',\s*'billing\.manage',\s*'finance\.payments\.collect'\]/);
    assert.match(routeSrc, /path="\/admin\/finance"[\s\S]*anyPermissions=\{\['finance\.reports\.view',\s*'finance\.approve',\s*'billing\.manage',\s*'finance\.payments\.collect'\]\}/);
    assert.match(svcSrc, /\/finance\/management\/overview/);
    assert.match(svcSrc, /\/finance\/management\/patient-ar/);
    assert.match(svcSrc, /\/finance\/management\/insurance-receivables/);
    assert.match(svcSrc, /\/finance\/management\/cashier-performance/);

    const permSrc = fs.readFileSync(path.resolve(__dirname, '../src/utils/permissions.js'), 'utf8');
    assert.match(permSrc, /Never hardcodes administrator privileges/);
    assert.doesNotMatch(navSrc, /path:\s*'\/admin\/finance'[^}]*requireAdmin/);
    assert.doesNotMatch(routeSrc, /path="\/admin\/finance"[^>]*requireAdmin/);
  });
});
