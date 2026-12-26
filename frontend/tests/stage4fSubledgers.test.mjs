import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 4F — Frontend Subledgers & Reconciliation UI integration contract', () => {
  const panelPath = path.resolve('frontend/src/components/finance/Stage4fSubledgerPanels.jsx');
  const pagePath = path.resolve('frontend/src/pages/FinanceAccountingPage.jsx');
  const svcPath = path.resolve('frontend/src/services/financeService.js');

  const panelSrc = fs.readFileSync(panelPath, 'utf8');
  const pageSrc = fs.readFileSync(pagePath, 'utf8');
  const svcSrc = fs.readFileSync(svcPath, 'utf8');

  assert.ok(panelSrc.includes('Stage4fSubledgerPanel'));
  assert.ok(panelSrc.includes('Subledger-to-GL Reconciliation'));
  assert.ok(panelSrc.includes('Facility Accounting Policy'));
  assert.ok(panelSrc.includes('Inventory Valuation & Missing-Cost Disclosure'));
  assert.ok(pageSrc.includes('Stage4fSubledgerPanel'));
  assert.ok(pageSrc.includes("id: 'subledgers'"));
  assert.ok(svcSrc.includes('/finance/subledger-reconciliation'));
  assert.ok(svcSrc.includes('/finance/fixed-assets'));
  assert.ok(svcSrc.includes('/finance/borrowings'));
  assert.ok(svcSrc.includes('/finance/related-parties'));
});
