const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { createMockDatabase } = require('./helpers/mockDb');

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
        authService,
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

async function loginAs(baseUrl, email, password) {
  const res = await request(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  return { token: res.json.data.token, user: res.json.data.user };
}

describe('MEDLINK Milestone 6D — Role Governance, Scoped Multi-Role Assignments, SoD & Effective Permissions', () => {
  let ctx;
  let adminToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();
    // Seed permissions onto accountant (59), auditor (52), department_head (56), doctor (4)
    state.role_permissions.push(
      { role_id: 4, permission_id: 12 },
      { role_id: 4, permission_id: 20 },
      { role_id: 56, permission_id: 8 },
      { role_id: 56, permission_id: 15 },
      { role_id: 59, permission_id: 10 },
      { role_id: 52, permission_id: 7 }
    );
    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('supports custom role descriptions, cloning, permission inspection, and facilities unresolved reporting', async () => {
    // 1. Facilities empty initially -> resolved: false
    const facBefore = await request(ctx.baseUrl, 'GET', '/api/admin/facilities', { token: adminToken });
    assert.equal(facBefore.status, 200);
    assert.equal(facBefore.json.data.resolved, false);
    assert.deepEqual(facBefore.json.data.facilities, []);

    // 2. Provision facility to create custom role with description + edit description + clone
    ctx.mockDb.getState().facilities.push({
      id: 1,
      code: 'FAC_VERIFY',
      name: 'Verification Hospital',
      facility_type: 'hospital',
      is_active: 1,
    });

    const facAfter = await request(ctx.baseUrl, 'GET', '/api/admin/facilities', { token: adminToken });
    assert.equal(facAfter.json.data.resolved, true);
    assert.equal(facAfter.json.data.facilities.length, 1);

    const createRes = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: adminToken,
      body: {
        name: 'ward_shift_lead',
        display_name: 'Ward Shift Lead',
        description: 'Leads nursing and bed coordination for an assigned ward.',
        role_category: 'clinical',
        facility_id: 1,
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(
      createRes.json.data.role.description,
      'Leads nursing and bed coordination for an assigned ward.'
    );

    const roleId = createRes.json.data.role.id;
    const patchDesc = await request(ctx.baseUrl, 'PATCH', `/api/admin/roles/${roleId}`, {
      token: adminToken,
      body: { description: 'Updated custom role description for ward supervision.' },
    });
    assert.equal(patchDesc.status, 200);
    assert.equal(
      patchDesc.json.data.role.description,
      'Updated custom role description for ward supervision.'
    );

    const cloneRes = await request(ctx.baseUrl, 'POST', `/api/admin/roles/56/clone`, {
      token: adminToken,
      body: {
        name: 'opd_dept_lead',
        display_name: 'OPD Department Lead',
        description: 'Department supervisor scoped to OPD.',
        copy_permissions: true,
        facility_id: 1,
      },
    });
    assert.equal(cloneRes.status, 201);
    assert.equal(cloneRes.json.data.role.permission_count, 2);
    assert.equal(cloneRes.json.data.role.description, 'Department supervisor scoped to OPD.');
  });

  it('assigns multiple scoped roles with validity windows, enforces deactivation/removal & SoD, and evaluates scope safely', async () => {
    ctx.mockDb.getState().facilities.push({
      id: 1,
      code: 'FAC_VERIFY',
      name: 'Verification Hospital',
      facility_type: 'hospital',
      is_active: 1,
    });

    // 1. Create a user with department-scoped doctor (dept 2) + future scheduled nurse role (3) + expired role
    const pastStart = '2020-01-01T00:00:00Z';
    const pastExpiry = '2021-01-01T00:00:00Z';
    const futureStart = '2099-01-01T00:00:00Z';

    const createRes = await request(ctx.baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        full_name: 'Multi Scoped Doctor',
        email: 'scoped.doc@stmichel.rw',
        password: 'ScopedDoc123!',
        department_id: 2,
        assignments: [
          { role_id: 4, scope_type: 'department', department_id: 2, facility_id: 1 },
          { role_id: 56, scope_type: 'department', department_id: 1, facility_id: 1, starts_at: futureStart },
          { role_id: 2, scope_type: 'facility', facility_id: 1, starts_at: pastStart, expires_at: pastExpiry },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    const createdUser = createRes.json.data.user;
    assert.equal(createdUser.role_assignments.length, 3);
    // Only role 4 (doctor) is currently effective!
    assert.deepEqual(createdUser.roles, ['doctor']);
    assert.ok(createdUser.permissions.includes('consultations.view'));
    assert.ok(!createdUser.permissions.includes('reports.view'));

    // 2. Login as that user & test evaluateUserScope directly
    const scopedLogin = await loginAs(ctx.baseUrl, 'scoped.doc@stmichel.rw', 'ScopedDoc123!');
    assert.deepEqual(scopedLogin.user.roles, ['doctor']);
    const meRes = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: scopedLogin.token });
    assert.equal(meRes.status, 200);
    const liveUser = meRes.json.data.user;

    const deptMatch = ctx.authService.evaluateUserScope(liveUser, 'consultations.view', {
      facilityId: 1,
      departmentId: 2,
    });
    assert.equal(deptMatch.allowed, true);
    assert.equal(deptMatch.scope_mode, 'department');

    const deptMismatch = ctx.authService.evaluateUserScope(liveUser, 'consultations.view', {
      facilityId: 1,
      departmentId: 1,
    });
    assert.equal(deptMismatch.allowed, false);
    assert.equal(deptMismatch.scope_mode, 'scope_mismatch');

    // 3. Assign active department_head role (56) on dept 2 -> merges effective permissions!
    const addRoleRes = await request(ctx.baseUrl, 'POST', `/api/admin/users/${createdUser.id}/roles`, {
      token: adminToken,
      body: {
        role_id: 56,
        scope_type: 'department',
        facility_id: 1,
        department_id: 2,
        reason: 'Acting OPD department lead',
      },
    });
    assert.equal(addRoleRes.status, 200);
    assert.deepEqual(addRoleRes.json.data.user.roles.sort(), ['department_head', 'doctor']);
    assert.ok(addRoleRes.json.data.user.permissions.includes('reports.view'));
    assert.ok(addRoleRes.json.data.user.effective_permissions.length >= 3);

    // 4. Deactivate the new active department_head assignment -> reports.view immediately disappears from effective permissions!
    const activeDeptHeadAssign = addRoleRes.json.data.user.role_assignments.find(
      (a) => a.role_id === 56 && a.is_currently_effective
    );
    const deactRes = await request(
      ctx.baseUrl,
      'PATCH',
      `/api/admin/users/${createdUser.id}/role-assignments/${activeDeptHeadAssign.id}/status`,
      { token: adminToken, body: { is_active: false, reason: 'Temporary lead ended' } }
    );
    assert.equal(deactRes.status, 200);
    assert.deepEqual(deactRes.json.data.user.roles, ['doctor']);
    assert.ok(!deactRes.json.data.user.permissions.includes('reports.view'));

    // 5. Cannot deactivate the user's LAST active assignment -> 400 USER_MUST_HAVE_ROLE
    const lastActiveAssign = deactRes.json.data.user.role_assignments.find((a) => a.is_currently_effective);
    const deactLast = await request(
      ctx.baseUrl,
      'PATCH',
      `/api/admin/users/${createdUser.id}/role-assignments/${lastActiveAssign.id}/status`,
      { token: adminToken, body: { is_active: false } }
    );
    assert.equal(deactLast.status, 400);
    assert.equal(deactLast.json.error.code, 'USER_MUST_HAVE_ROLE');

    // 6. SoD conflict blocked: cannot assign auditor (52) + accountant (59) simultaneously -> 409 SOD_CONFLICT
    const sodUser = await request(ctx.baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        full_name: 'SoD Blocked User',
        email: 'sod.conflict@stmichel.rw',
        password: 'SodTestUser123!',
        role_ids: [52, 59],
      },
    });
    assert.equal(sodUser.status, 409);
    assert.equal(sodUser.json.error.code, 'SOD_CONFLICT');
  });

  it('allows Admin explicit unassigned custom role create/clone when facilities=0 while blocking implicit and non-admin attempts', async () => {
    // 1. Implicit create & clone (without allow_unassigned_scope) remain blocked with 409 FACILITY_SCOPE_REQUIRED
    const implicitCreate = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: adminToken,
      body: { name: 'implicit_blocked_role', role_category: 'admin_ops' },
    });
    assert.equal(implicitCreate.status, 409);
    assert.equal(implicitCreate.json.error.code, 'FACILITY_SCOPE_REQUIRED');

    const implicitClone = await request(ctx.baseUrl, 'POST', '/api/admin/roles/56/clone', {
      token: adminToken,
      body: { name: 'implicit_blocked_clone', copy_permissions: true },
    });
    assert.equal(implicitClone.status, 409);
    assert.equal(implicitClone.json.error.code, 'FACILITY_SCOPE_REQUIRED');

    // 2. Non-admin with roles.manage (hr_manager) cannot bypass via allow_unassigned_scope -> 403 ADMIN_REQUIRED
    const state = ctx.mockDb.getState();
    const rolesManagePerm = state.permissions.find((p) => p.permission_code === 'roles.manage');
    const permsManagePerm = state.permissions.find((p) => p.permission_code === 'permissions.manage');
    state.role_permissions.push(
      { role_id: 58, permission_id: rolesManagePerm.id },
      { role_id: 58, permission_id: permsManagePerm.id }
    );
    const hrCreate = await request(ctx.baseUrl, 'POST', '/api/admin/users', {
      token: adminToken,
      body: {
        full_name: 'HR Non-Admin',
        email: 'hr.nonadmin@stmichel.rw',
        password: 'HrNonAdmin123!',
        role_ids: [58],
      },
    });
    assert.equal(hrCreate.status, 201);
    const hrToken = (await loginAs(ctx.baseUrl, 'hr.nonadmin@stmichel.rw', 'HrNonAdmin123!')).token;

    const hrUnassignedCreate = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: hrToken,
      body: {
        name: 'hr_unassigned_blocked',
        role_category: 'hr',
        allow_unassigned_scope: true,
      },
    });
    assert.equal(hrUnassignedCreate.status, 403);
    assert.equal(hrUnassignedCreate.json.error.code, 'ADMIN_REQUIRED');

    const hrUnassignedClone = await request(ctx.baseUrl, 'POST', '/api/admin/roles/56/clone', {
      token: hrToken,
      body: {
        name: 'hr_unassigned_clone_blocked',
        copy_permissions: false,
        allow_unassigned_scope: true,
      },
    });
    assert.equal(hrUnassignedClone.status, 403);
    assert.equal(hrUnassignedClone.json.error.code, 'ADMIN_REQUIRED');

    // 3. Admin explicit allow_unassigned_scope succeeds for create & clone with facility_id=null and audit trail
    const adminCreate = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
      token: adminToken,
      body: {
        name: 'quality_assurance_lead',
        display_name: 'Quality Assurance Lead',
        description: 'Unassigned custom governance role pending Facility #1.',
        role_category: 'audit',
        allow_unassigned_scope: true,
      },
    });
    assert.equal(adminCreate.status, 201);
    assert.equal(adminCreate.json.data.role.facility_id, null);
    assert.equal(adminCreate.json.data.role.role_scope, 'unassigned');
    assert.equal(adminCreate.json.data.role.permission_count, 0);

    const adminClone = await request(ctx.baseUrl, 'POST', '/api/admin/roles/56/clone', {
      token: adminToken,
      body: {
        name: 'opd_coordinator_unassigned',
        display_name: 'OPD Coordinator (Unassigned)',
        copy_permissions: true,
        allow_unassigned_scope: true,
      },
    });
    assert.equal(adminClone.status, 201);
    assert.equal(adminClone.json.data.role.facility_id, null);
    assert.equal(adminClone.json.data.role.role_scope, 'unassigned');
    assert.equal(adminClone.json.data.role.permission_count, 2);
  });
});
