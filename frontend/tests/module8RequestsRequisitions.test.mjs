import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 8 Frontend — Requests & Requisitions UI Contract', () => {
  const svc = fs.readFileSync(path.join(root, 'src/services/requestsRequisitionsService.js'), 'utf8');
  assert.match(svc, /getRequestsDashboard/);
  assert.match(svc, /createInternalRequest/);
  assert.match(svc, /reviewInternalRequest/);
  assert.match(svc, /fulfillInternalRequest/);
  assert.match(svc, /createShortageRequisition/);

  const page = fs.readFileSync(path.join(root, 'src/pages/RequestsRequisitionsPage.jsx'), 'utf8');
  assert.match(page, /Requests &amp; Requisitions|Requests & Requisitions/);
  assert.match(page, /Fulfill Available/);
  assert.match(page, /Raise Requisition/);

  const routes = fs.readFileSync(path.join(root, 'src/routes/AppRoutes.jsx'), 'utf8');
  assert.match(routes, /path="\/requests-requisitions"/);
  assert.match(routes, /RequestsRequisitionsPage/);

  const nav = fs.readFileSync(path.join(root, 'src/app/navigation.js'), 'utf8');
  assert.match(nav, /key: 'requests-requisitions'/);
});
