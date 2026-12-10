const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createMockDatabase } = require('./helpers/mockDb');
const {
  escapeLikePattern,
  validateEmail,
  validateStrongPassword,
  validateDateRange,
  parsePositiveIntArray,
} = require('../src/utils/validation');
const { redactSensitive } = require('../src/services/audit.service');

const TEST_JWT_SECRET = 'test-only-medlink-jwt-secret-at-least-64-bytes-long-0123456789abcdef';

function setupIsolatedApp() {
  process.env.NODE_ENV = 'test';
  process.env.DB_NAME = 'medlink_test';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.JWT_EXPIRES_IN = '8h';
  process.env.FRONTEND_ORIGIN = 'http://localhost:5173';
  process.env.TRUST_PROXY = 'false';

  const srcRoot = path.resolve(__dirname, '../src');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(srcRoot)) {
      delete require.cache[key];
    }
  }

  const dbPath = require.resolve('../src/config/db');
  const mockDb = createMockDatabase();
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: mockDb,
  };

  const app = require('../src/app');
  const authService = require('../src/services/auth.service');
  authService.resetRevocationStoresForTests();

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        mockDb,
        close: () => new Promise((res) => server.close(res)),
      });
    });
  });
}

async function request(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

describe('MEDLINK Milestone 5B — Unit & Administrative Regression Tests', () => {
  describe('Validation & Audit Redaction Unit Tests', () => {
    it('escapes SQL LIKE wildcards safely and handles null/undefined', () => {
      assert.equal(escapeLikePattern('100%_test\\path'), '100\\%\\_test\\\\path');
      assert.equal(escapeLikePattern(null), '');
      assert.equal(escapeLikePattern(undefined), '');
    });

    it('validates emails, passwords, date ranges, and integer arrays', () => {
      assert.equal(validateEmail(' Admin@StMichel.rw '), 'admin@stmichel.rw');
      assert.equal(validateEmail('not-an-email'), null);
      assert.equal(validateStrongPassword('weak').valid, false);
      assert.equal(validateStrongPassword('ValidPass1').valid, true);
      assert.equal(validateDateRange('2026-12-10', '2026-12-01').valid, false);
      assert.equal(validateDateRange('2026-02-30', '2026-03-01').valid, false);
      assert.deepEqual(parsePositiveIntArray([1, 2, 1, 3]), [1, 2, 3]);
    });

    it('recursively redacts sensitive keys including snake_case password fields from audit logs', async () => {
      const cleaned = redactSensitive({
        email: 'a@b.rw',
        password: 'secret',
        new_password: 'NewSecret123',
        current_password: 'OldSecret123',
        confirm_password: 'NewSecret123',
        card_number: 'INSURANCE-CARD-01',
        policy_number: 'POLICY-01',
        principal_member_number: 'PRINCIPAL-01',
        dependant_number: 'BENEFICIARY-01',
        nested: { token: 'jwt', password_hash: 'hash', new_password: 'nestedSecret', ok: true },
      });
      assert.deepEqual(cleaned, { email: 'a@b.rw', nested: { ok: true } });

      // Also prove persisted audit records strip snake_case password fields
      const isoCtx = await setupIsolatedApp();
      try {
        const { logAuditEvent } = require('../src/services/audit.service');
        await logAuditEvent({
          userId: 1,
          action: 'update',
          tableName: 'users',
          recordId: 4,
          oldValue: { current_password: 'OldPassword999', label: 'kept' },
          newValue: {
            new_password: 'NewPassword999',
            confirm_password: 'NewPassword999',
            card_number: 'INSURANCE-CARD-01',
            policy_number: 'POLICY-01',
            principal_member_number: 'PRINCIPAL-01',
            dependant_number: 'BENEFICIARY-01',
            updated: true,
          },
          reason: 'Redaction check',
        });
        const rows = isoCtx.mockDb.getState().audit_logs;
        assert.equal(rows.length, 1);
        const raw = `${rows[0].old_value} ${rows[0].new_value}`;
        assert.equal(raw.includes('OldPassword999'), false);
        assert.equal(raw.includes('NewPassword999'), false);
        assert.equal(raw.includes('new_password'), false);
        assert.equal(raw.includes('current_password'), false);
        assert.equal(raw.includes('confirm_password'), false);
        for (const identifier of [
          'INSURANCE-CARD-01',
          'POLICY-01',
          'PRINCIPAL-01',
          'BENEFICIARY-01',
        ]) {
          assert.equal(raw.includes(identifier), false);
        }
        assert.deepEqual(JSON.parse(rows[0].new_value), { updated: true });
      } finally {
        await isoCtx.close();
      }
    });
  });

  describe('Administrative, RBAC, Audit & Dashboard API Regressions', () => {
    let ctx;
    let adminToken;

    beforeEach(async () => {
      ctx = await setupIsolatedApp();
      const loginRes = await request(ctx.baseUrl, 'POST', '/api/auth/login', {
        body: { email: 'admin@stmichel.rw', password: 'AdminTest123' },
      });
      adminToken = loginRes.json.data.token;
    });

    afterEach(async () => {
      await ctx.close();
    });

    it('health, departments CRUD, and audit logs remain operational', async () => {
      const health = await request(ctx.baseUrl, 'GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.status, 'ok');

      const createdDept = await request(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: adminToken,
        body: { name: 'Laboratory', type: 'lab' },
      });
      assert.equal(createdDept.status, 201);
      const deptId = createdDept.json.data.department.id;

      const updatedDept = await request(ctx.baseUrl, 'PATCH', `/api/admin/departments/${deptId}`, {
        token: adminToken,
        body: { name: 'Central Laboratory' },
      });
      assert.equal(updatedDept.status, 200);
      assert.equal(updatedDept.json.data.department.name, 'Central Laboratory');

      const toggleDept = await request(ctx.baseUrl, 'PATCH', `/api/admin/departments/${deptId}/status`, {
        token: adminToken,
        body: { is_active: false, reason: 'Renovation' },
      });
      assert.equal(toggleDept.status, 200);
      assert.equal(toggleDept.json.data.department.is_active, false);

      const audits = await request(ctx.baseUrl, 'GET', '/api/admin/audit-logs', { token: adminToken });
      assert.equal(audits.status, 200);
      assert.ok(audits.json.data.items.length >= 4);
    });

    it('roles, permissions core protection, and self/last-admin locks continue working', async () => {
      // Unresolved facility_id blocks accidental globally shared custom role creation
      const blockedUnresolved = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
        token: adminToken,
        body: { name: 'ward_supervisor' },
      });
      assert.equal(blockedUnresolved.status, 409);
      assert.equal(blockedUnresolved.json.error.code, 'FACILITY_SCOPE_REQUIRED');

      // Seed resolved facility row in mockDb for custom role CRUD verification
      ctx.mockDb.getState().facilities.push({
        id: 1,
        code: 'TEST_FAC_1',
        name: 'Test Facility #1',
        is_active: 1,
      });

      const newRole = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
        token: adminToken,
        body: { name: 'ward_supervisor' },
      });
      assert.equal(newRole.status, 201);
      assert.equal(newRole.json.data.role.facility_id, 1);
      const roleId = newRole.json.data.role.id;

      const renameSystem = await request(ctx.baseUrl, 'PATCH', '/api/admin/roles/4', {
        token: adminToken,
        body: { name: 'chief_doctor' },
      });
      assert.equal(renameSystem.status, 403);
      assert.equal(renameSystem.json.error.code, 'SYSTEM_ROLE_PROTECTED');

      const removeCore = await request(ctx.baseUrl, 'DELETE', '/api/admin/roles/1/permissions/5', {
        token: adminToken,
      });
      assert.equal(removeCore.status, 400);
      assert.equal(removeCore.json.error.code, 'ADMIN_CORE_PERMISSIONS_REQUIRED');

      // Legitimate admin can remove non-core permissions from admin role and reassign them
      const removeNonCoreFromAdmin = await request(ctx.baseUrl, 'DELETE', '/api/admin/roles/1/permissions/8', {
        token: adminToken,
      });
      assert.equal(removeNonCoreFromAdmin.status, 200);
      const reassignNonCoreToAdmin = await request(ctx.baseUrl, 'POST', '/api/admin/roles/1/permissions', {
        token: adminToken,
        body: { permission_id: 8 },
      });
      assert.equal(reassignNonCoreToAdmin.status, 200);

      const deleteRole = await request(ctx.baseUrl, 'DELETE', `/api/admin/roles/${roleId}`, {
        token: adminToken,
      });
      assert.equal(deleteRole.status, 200);

      // Admin cannot deactivate self (400 SELF_ADMIN_LOCKOUT)
      const selfLock = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/1/status', {
        token: adminToken,
        body: { is_active: false },
      });
      assert.equal(selfLock.status, 400);
      assert.equal(selfLock.json.error.code, 'SELF_ADMIN_LOCKOUT');
    });

    it('enforces 3-tier role governance across protected roles, editable templates, and role cloning', async () => {
      // 1. Listing roles returns 33 catalog roles (14 protected_system + 19 editable_template)
      const listRes = await request(ctx.baseUrl, 'GET', '/api/admin/roles', {
        token: adminToken,
      });
      assert.equal(listRes.status, 200);
      const roles = listRes.json.data.roles;
      const protectedRoles = roles.filter((r) => r.role_classification === 'protected_system');
      const templateRoles = roles.filter((r) => r.role_classification === 'editable_template');
      assert.equal(protectedRoles.length, 14);
      assert.equal(templateRoles.length, 19);

      // 2. OD-1 protected role (e.g. managing_director) cannot be renamed or deleted
      const mdRole = roles.find((r) => r.name === 'managing_director');
      assert.ok(mdRole);
      const renameMd = await request(ctx.baseUrl, 'PATCH', `/api/admin/roles/${mdRole.id}`, {
        token: adminToken,
        body: { name: 'ceo_custom' },
      });
      assert.equal(renameMd.status, 403);
      assert.equal(renameMd.json.error.code, 'SYSTEM_ROLE_PROTECTED');

      const deleteMd = await request(ctx.baseUrl, 'DELETE', `/api/admin/roles/${mdRole.id}`, {
        token: adminToken,
      });
      assert.equal(deleteMd.status, 403);
      assert.equal(deleteMd.json.error.code, 'SYSTEM_ROLE_PROTECTED');

      // 3. Editable template (e.g. accountant) allows display_name edit, blocks internal name rename and deletion
      const accountantRole = roles.find((r) => r.name === 'accountant');
      assert.ok(accountantRole);
      const editDisplayOk = await request(ctx.baseUrl, 'PATCH', `/api/admin/roles/${accountantRole.id}`, {
        token: adminToken,
        body: { display_name: 'Chief Accountant' },
      });
      assert.equal(editDisplayOk.status, 200);
      assert.equal(editDisplayOk.json.data.role.name, 'accountant');
      assert.equal(editDisplayOk.json.data.role.display_name, 'Chief Accountant');

      const renameTemplateKey = await request(ctx.baseUrl, 'PATCH', `/api/admin/roles/${accountantRole.id}`, {
        token: adminToken,
        body: { name: 'accountant_renamed' },
      });
      assert.equal(renameTemplateKey.status, 403);
      assert.equal(renameTemplateKey.json.error.code, 'SYSTEM_TEMPLATE_PROTECTED');

      const deleteTemplate = await request(ctx.baseUrl, 'DELETE', `/api/admin/roles/${accountantRole.id}`, {
        token: adminToken,
      });
      assert.equal(deleteTemplate.status, 403);
      assert.equal(deleteTemplate.json.error.code, 'SYSTEM_TEMPLATE_PROTECTED');

      // 4. Ensure facility is configured before cloning; verify cloned role receives facility_id (not NULL)
      ctx.mockDb.getState().facilities.push({
        id: 1,
        code: 'TEST_FAC_1',
        name: 'Test Facility #1',
        is_active: 1,
      });

      const cloneRes = await request(ctx.baseUrl, 'POST', `/api/admin/roles/${accountantRole.id}/clone`, {
        token: adminToken,
        body: {
          name: 'senior_accountant_custom',
          display_name: 'Senior Accountant Custom',
          copy_permissions: true,
        },
      });
      assert.equal(cloneRes.status, 201);
      const cloned = cloneRes.json.data.role;
      assert.equal(cloned.role_classification, 'custom');
      assert.equal(cloned.is_protected, false);
      assert.equal(cloned.is_template, false);
      assert.equal(cloned.facility_id, 1);

      const delCloned = await request(ctx.baseUrl, 'DELETE', `/api/admin/roles/${cloned.id}`, {
        token: adminToken,
      });
      assert.equal(delCloned.status, 200);
    });

    it('dashboard overview, appointments, revenue reconciliation, and bed occupancy return expected contracts', async () => {
      const overview = await request(ctx.baseUrl, 'GET', '/api/admin/dashboard/overview', {
        token: adminToken,
      });
      assert.equal(overview.status, 200);
      assert.equal(overview.json.data.stats.total_patients, 1);
      assert.equal(overview.json.data.stats.total_beds, 2);

      const appts = await request(ctx.baseUrl, 'GET', '/api/admin/dashboard/appointments', {
        token: adminToken,
      });
      assert.equal(appts.status, 200);
      assert.equal(appts.json.data.summary.total, 2);

      const revenue = await request(ctx.baseUrl, 'GET', '/api/admin/dashboard/revenue', {
        token: adminToken,
      });
      assert.equal(revenue.status, 200);
      assert.equal(revenue.json.data.period_invoicing.total_invoiced, 10000);
      assert.equal(revenue.json.data.period_collections.total_collected, 2000);
      assert.equal(revenue.json.data.as_of_outstanding_receivables.total_outstanding, 8000);
      assert.equal(revenue.json.data.as_of_outstanding_receivables.reconciles, true);

      const beds = await request(ctx.baseUrl, 'GET', '/api/admin/dashboard/bed-occupancy', {
        token: adminToken,
      });
      assert.equal(beds.status, 200);
      assert.equal(beds.json.data.summary.total_beds, 2);
      assert.equal(beds.json.data.summary.occupied_beds, 1);
    });
  });
});
