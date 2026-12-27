import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 7D Frontend — RPM Dashboards, Trend Charts, Exports & Management Reporting UI', () => {
  const chart = fs.readFileSync(path.join(root, 'src/components/rpm/RpmTrendChart.jsx'), 'utf8');
  assert.match(chart, /recharts/);
  assert.match(chart, /LineChart/);
  assert.match(chart, /ReferenceLine/);
  assert.match(chart, /Missing Measurement Intervals/);
  assert.match(chart, /not be interpreted as medical diagnoses/);

  const rpmSvc = fs.readFileSync(path.join(root, 'src/services/rpmService.js'), 'utf8');
  assert.match(rpmSvc, /getRpmClinicianDashboard/);
  assert.match(rpmSvc, /getRpmPatientTrends/);
  assert.match(rpmSvc, /exportRpmPatientReport/);
  assert.match(rpmSvc, /getRpmManagementReport/);
  assert.match(rpmSvc, /exportRpmManagementReport/);

  const rpmPage = fs.readFileSync(path.join(root, 'src/pages/RpmClinicianPage.jsx'), 'utf8');
  assert.match(rpmPage, /RpmTrendChart/);
  assert.match(rpmPage, /Export CSV/);
  assert.match(rpmPage, /Export PDF/);
  assert.match(rpmPage, /Aggregate CSV/);

  const portalPage = fs.readFileSync(path.join(root, 'src/pages/PatientPortalPage.jsx'), 'utf8');
  assert.match(portalPage, /RpmTrendChart/);
  assert.match(portalPage, /Download CSV Report/);
  assert.match(portalPage, /Download PDF Report/);
});
