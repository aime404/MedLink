import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FRONTEND_DIR = path.resolve(import.meta.dirname, '..');

describe('Stage 11 — Hospital Management Operations Frontend Contract', () => {
  it('OperationsReportsPage implements all 4 tabs, filters, sample-size disclosures, and CSV export', () => {
    const pageSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/pages/OperationsReportsPage.jsx'), 'utf8');
    assert.match(pageSrc, /Patient Flow & Bottlenecks/);
    assert.match(pageSrc, /Department Performance & TAT/);
    assert.match(pageSrc, /Staff Workload & Schedule Coverage/);
    assert.match(pageSrc, /Resource Utilization & Export/);
    assert.match(pageSrc, /granularity/);
    assert.match(pageSrc, /facility_id/);
    assert.match(pageSrc, /department_id/);
    assert.match(pageSrc, /Insufficient data/);
    assert.match(pageSrc, /exportManagementOperationsCsv/);
  });

  it('navigation.js and AppRoutes.jsx expose /operations-reports and /operations/reports with reports.view or hmis.view', () => {
    const navSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/app/navigation.js'), 'utf8');
    const routesSrc = fs.readFileSync(path.join(FRONTEND_DIR, 'src/routes/AppRoutes.jsx'), 'utf8');
    assert.match(navSrc, /path:\s*'\/operations-reports'/);
    assert.match(navSrc, /anyPermissions:\s*\['reports\.view',\s*'hmis\.view'\]/);
    assert.match(routesSrc, /path="\/operations-reports"/);
    assert.match(routesSrc, /path="\/operations\/reports"/);
  });
});
