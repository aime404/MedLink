const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const jwt = require('jsonwebtoken');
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

async function request(baseUrl, method, urlPath, { token = null, body = undefined, rawBody = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

async function loginAs(baseUrl, email, password) {
  const res = await request(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login failed for ${email}: ${res.text}`);
  return res.json.data;
}

describe('MEDLINK Milestone 5B — Security & Privilege Escalation Tests', () => {
  let ctx;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
  });

  afterEach(async () => {
    await ctx.close();
  });

  describe('A. Authentication & Session Revocation (Finding 4)', () => {
    it('rejects unknown email, wrong password, and inactive account with uniform 401', async () => {
      const r1 = await request(ctx.baseUrl, 'POST', '/api/auth/login', {
        body: { email: 'missing@stmichel.rw', password: 'WrongPassword1' },
      });
      const r2 = await request(ctx.baseUrl, 'POST', '/api/auth/login', {
        body: { email: 'admin@stmichel.rw', password: 'WrongPassword1' },
      });
      const r3 = await request(ctx.baseUrl, 'POST', '/api/auth/login', {
        body: { email: 'inactive@stmichel.rw', password: 'StaffTest123' },
      });

      for (const r of [r1, r2, r3]) {
        assert.equal(r.status, 401);
        assert.equal(r.json.error.code, 'INVALID_CREDENTIALS');
        assert.equal(r.json.error.message, 'Invalid email or password.');
      }
    });

    it('rejects expired, tampered, non-HS256, missing-jti, and malformed-tv tokens', async () => {
      const expired = jwt.sign({ sub: 1, jti: 'exp-1', tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '-10s',
      });
      const rExp = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: expired });
      assert.equal(rExp.status, 401);
      assert.equal(rExp.json.error.code, 'TOKEN_EXPIRED');

      const wrongAlg = jwt.sign({ sub: 1, jti: 'alg-1', tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS512',
        expiresIn: '1h',
      });
      const rAlg = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: wrongAlg });
      assert.equal(rAlg.status, 401);
      assert.equal(rAlg.json.error.code, 'INVALID_TOKEN');

      const rTampered = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: `${expired.slice(0, -4)}xxxx`,
      });
      assert.equal(rTampered.status, 401);

      const missingJti = jwt.sign({ sub: 1, tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });
      const rMissingJti = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: missingJti });
      assert.equal(rMissingJti.status, 401);
      assert.equal(rMissingJti.json.error.code, 'INVALID_TOKEN');

      const emptyJti = jwt.sign({ sub: 1, jti: '   ', tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });
      const rEmptyJti = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: emptyJti });
      assert.equal(rEmptyJti.status, 401);
      assert.equal(rEmptyJti.json.error.code, 'INVALID_TOKEN');

      for (const badTvPayload of [
        { sub: 1, jti: 'tv-missing' },
        { sub: 1, jti: 'tv-str', tv: '0' },
        { sub: 1, jti: 'tv-neg', tv: -1 },
        { sub: 1, jti: 'tv-float', tv: 1.5 },
        { sub: 1, jti: 'tv-null', tv: null },
      ]) {
        const badTvToken = jwt.sign(badTvPayload, TEST_JWT_SECRET, {
          algorithm: 'HS256',
          expiresIn: '1h',
        });
        const rBadTv = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: badTvToken });
        assert.equal(rBadTv.status, 401);
        assert.equal(rBadTv.json.error.code, 'INVALID_TOKEN');
      }

      await assert.rejects(
        () => ctx.authService.recordLogout({ userId: 1, email: 'admin@stmichel.rw', tokenPayload: { sub: 1 } }),
        (err) => err.statusCode === 401 && err.code === 'INVALID_TOKEN'
      );
    });

    it('revokes access token immediately on POST /api/auth/logout without affecting other users', async () => {
      const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
      const doctorLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');

      const logoutRes = await request(ctx.baseUrl, 'POST', '/api/auth/logout', {
        token: doctorLogin.token,
      });
      assert.equal(logoutRes.status, 200);

      const afterLogout = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: doctorLogin.token,
      });
      assert.equal(afterLogout.status, 401);
      assert.equal(afterLogout.json.error.code, 'TOKEN_REVOKED');

      const adminStillValid = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: adminLogin.token,
      });
      assert.equal(adminStillValid.status, 200);
    });

    it('revokes target user active tokens on password reset and allows immediate login with new password', async () => {
      const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
      const docLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');

      const resetRes = await request(ctx.baseUrl, 'POST', '/api/admin/users/4/reset-password', {
        token: adminLogin.token,
        body: { new_password: 'NewDoctorPass2026', reason: 'Security rotation' },
      });
      assert.equal(resetRes.status, 200);

      const oldTokenCheck = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: docLogin.token,
      });
      assert.equal(oldTokenCheck.status, 401);
      assert.equal(oldTokenCheck.json.error.code, 'TOKEN_REVOKED');

      const newLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'NewDoctorPass2026');
      const newTokenCheck = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: newLogin.token,
      });
      assert.equal(newTokenCheck.status, 200);
    });

    it('blocks access on deactivation and keeps old tokens invalid after reactivation while fresh login works', async () => {
      const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
      const docLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');

      const deactivateRes = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/4/status', {
        token: adminLogin.token,
        body: { is_active: false, reason: 'Offboarded' },
      });
      assert.equal(deactivateRes.status, 200);

      const meAfterDeactivate = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: docLogin.token,
      });
      assert.equal(meAfterDeactivate.status, 401);
      assert.equal(meAfterDeactivate.json.error.code, 'TOKEN_REVOKED');

      const reactivateRes = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/4/status', {
        token: adminLogin.token,
        body: { is_active: true, reason: 'Rehired' },
      });
      assert.equal(reactivateRes.status, 200);

      // Old pre-deactivation token MUST remain revoked after reactivation
      const oldAfterReactivate = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: docLogin.token,
      });
      assert.equal(oldAfterReactivate.status, 401);
      assert.equal(oldAfterReactivate.json.error.code, 'TOKEN_REVOKED');

      // Fresh login after reactivation works cleanly
      const freshDocLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');
      const meFresh = await request(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: freshDocLogin.token,
      });
      assert.equal(meFresh.status, 200);
    });

    it('prunes expired JTI entries at >= 1000 revocations while preserving active revocations', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      for (let i = 0; i < 600; i += 1) {
        ctx.authService.revokeAccessToken({ jti: `short-jti-${i}`, exp: nowSec + 1 });
      }
      for (let i = 0; i < 400; i += 1) {
        ctx.authService.revokeAccessToken({ jti: `long-jti-${i}`, exp: nowSec + 3600 });
      }
      assert.equal(ctx.authService.getRevocationStatsForTests().revokedJtisSize, 1000);

      await new Promise((resolve) => setTimeout(resolve, 1150));

      const freshToken = jwt.sign({ sub: 1, jti: 'active-trigger-jti', tv: 0 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });
      ctx.mockDb.getState().user_sessions.push({
        jti: 'active-trigger-jti',
        user_id: 1,
        status: 'active',
        idle_expires_at: new Date(Date.now() + 30 * 60000).toISOString(),
        absolute_expires_at: new Date(Date.now() + 8 * 3600000).toISOString(),
      });
      const triggerPayload = jwt.verify(freshToken, TEST_JWT_SECRET);
      ctx.authService.revokeAccessToken(triggerPayload);

      // 600 expired entries pruned; 400 long-lived + 1 trigger remain
      assert.equal(ctx.authService.getRevocationStatsForTests().revokedJtisSize, 401);

      const revokedRes = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: freshToken });
      assert.equal(revokedRes.status, 401);
      assert.equal(revokedRes.json.error.code, 'TOKEN_REVOKED');
    });
  });

  describe('B. Critical Privilege Escalation Guards & Blocked Audit Integrity (Findings 1–3)', () => {
    it('Finding 1: blocks non-admin with users.update from updating or resetting password of an admin account and records blocked audit', async () => {
      // Grant HR clerk (user 3, role 2 = receptionist) users.view (1) and users.update (3)
      const state = ctx.mockDb.getState();
      state.role_permissions.push({ role_id: 2, permission_id: 1 }, { role_id: 2, permission_id: 3 });

      const hrLogin = await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123');

      // Attempt email takeover on admin user id=1
      const patchRes = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/1', {
        token: hrLogin.token,
        body: { email: 'attacker@evil.test' },
      });
      assert.equal(patchRes.status, 403);
      assert.equal(patchRes.json.error.code, 'ADMIN_REQUIRED');
      assert.equal(state.users.find((u) => u.id === 1).email, 'admin@stmichel.rw');

      // Attempt password reset on admin user id=1
      const resetRes = await request(ctx.baseUrl, 'POST', '/api/admin/users/1/reset-password', {
        token: hrLogin.token,
        body: { new_password: 'Takeover123!' },
      });
      assert.equal(resetRes.status, 403);
      assert.equal(resetRes.json.error.code, 'ADMIN_REQUIRED');

      // Confirm original admin password still works
      await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');

      // Non-admin with users.update CAN still update a non-admin user (user id=4)
      const nonAdminOk = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/4', {
        token: hrLogin.token,
        body: { full_name: 'Doctor Updated' },
      });
      assert.equal(nonAdminOk.status, 200);

      // Verify blocked attempts persisted in audit_logs despite transaction rollback
      const blockedLogs = ctx.mockDb.getState().audit_logs.filter((a) => {
        const parsed = a.new_value ? JSON.parse(a.new_value) : {};
        return a.user_id === 3 && parsed.outcome === 'blocked';
      });
      assert.equal(blockedLogs.length, 2);
    });

    it('Finding 2: blocks non-admin with users.create/users.update + roles.manage from assigning admin role or modifying admin user roles', async () => {
      const state = ctx.mockDb.getState();
      // Grant receptionist (role 2) users.create (2), users.update (3), roles.manage (5), users.deactivate (4)
      state.role_permissions.push(
        { role_id: 2, permission_id: 2 },
        { role_id: 2, permission_id: 3 },
        { role_id: 2, permission_id: 4 },
        { role_id: 2, permission_id: 5 }
      );

      const hrLogin = await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123');

      // 1. Create new user with admin role (role_id=1) -> 403
      const createAdminAttempt = await request(ctx.baseUrl, 'POST', '/api/admin/users', {
        token: hrLogin.token,
        body: {
          full_name: 'Rogue Admin',
          email: 'rogue@stmichel.rw',
          password: 'RoguePass123',
          role_ids: [1],
        },
      });
      assert.equal(createAdminAttempt.status, 403);
      assert.equal(createAdminAttempt.json.error.code, 'ADMIN_REQUIRED');
      assert.equal(state.users.some((u) => u.email === 'rogue@stmichel.rw'), false);

      // 2. Replace own roles to include admin (PUT /api/admin/users/3/roles) -> 403
      const replaceSelfAdmin = await request(ctx.baseUrl, 'PUT', '/api/admin/users/3/roles', {
        token: hrLogin.token,
        body: { role_ids: [1, 2] },
      });
      assert.equal(replaceSelfAdmin.status, 403);
      assert.equal(replaceSelfAdmin.json.error.code, 'ADMIN_REQUIRED');

      // 3. Assign admin incrementally (POST /api/admin/users/3/roles) -> 403
      const assignSelfAdmin = await request(ctx.baseUrl, 'POST', '/api/admin/users/3/roles', {
        token: hrLogin.token,
        body: { role_id: 1 },
      });
      assert.equal(assignSelfAdmin.status, 403);

      // 4. Modify/remove roles of existing admin user id=2 -> 403
      const assignToAdmin = await request(ctx.baseUrl, 'POST', '/api/admin/users/2/roles', {
        token: hrLogin.token,
        body: { role_id: 4 },
      });
      assert.equal(assignToAdmin.status, 403);

      const removeFromAdmin = await request(ctx.baseUrl, 'DELETE', '/api/admin/users/2/roles/1', {
        token: hrLogin.token,
      });
      assert.equal(removeFromAdmin.status, 403);

      // 5. Deactivate an existing admin user id=2 -> 403
      const deactivateAdmin = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/2/status', {
        token: hrLogin.token,
        body: { is_active: false },
      });
      assert.equal(deactivateAdmin.status, 403);
      assert.equal(state.users.find((u) => u.id === 2).is_active, 1);

      // 6. Non-admin CAN still create/update roles for non-admin staff
      const createStaffOk = await request(ctx.baseUrl, 'POST', '/api/admin/users', {
        token: hrLogin.token,
        body: {
          full_name: 'Normal Nurse',
          email: 'nurse1@stmichel.rw',
          password: 'NursePass123',
          role_ids: [3],
        },
      });
      assert.equal(createStaffOk.status, 201);

      // Confirm all 6 blocked attempts were logged in audit_logs despite rollback
      const blockedLogs = ctx.mockDb.getState().audit_logs.filter((a) => {
        const parsed = a.new_value ? JSON.parse(a.new_value) : {};
        return a.user_id === 3 && parsed.outcome === 'blocked';
      });
      assert.equal(blockedLogs.length, 6);
    });

    it('Finding 3: blocks non-admin with permissions.manage from altering admin role or assigning protected/unheld permissions', async () => {
      const state = ctx.mockDb.getState();
      // Grant receptionist (role 2) permissions.manage (6) and reports.view (8)
      state.role_permissions.push({ role_id: 2, permission_id: 6 }, { role_id: 2, permission_id: 8 });

      const hrLogin = await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123');

      // 1. Modify admin role (role_id=1) via PUT/POST/DELETE -> 403 ADMIN_REQUIRED
      const putAdminRole = await request(ctx.baseUrl, 'PUT', '/api/admin/roles/1/permissions', {
        token: hrLogin.token,
        body: { permission_ids: [1, 2, 3, 4, 5, 6, 7] },
      });
      assert.equal(putAdminRole.status, 403);
      assert.equal(putAdminRole.json.error.code, 'ADMIN_REQUIRED');

      const postAdminRole = await request(ctx.baseUrl, 'POST', '/api/admin/roles/1/permissions', {
        token: hrLogin.token,
        body: { permission_id: 8 },
      });
      assert.equal(postAdminRole.status, 403);

      const delAdminRole = await request(ctx.baseUrl, 'DELETE', '/api/admin/roles/1/permissions/8', {
        token: hrLogin.token,
      });
      assert.equal(delAdminRole.status, 403);

      // 2. Grant protected admin core permission (users.update = 3) to own role (role 2) -> 403 FORBIDDEN
      const escalateCore = await request(ctx.baseUrl, 'POST', '/api/admin/roles/2/permissions', {
        token: hrLogin.token,
        body: { permission_id: 3 },
      });
      assert.equal(escalateCore.status, 403);
      assert.equal(escalateCore.json.error.code, 'FORBIDDEN');

      // 3. Grant permissions.manage (6) to another role (role 3 = nurse) -> 403 FORBIDDEN (admin core)
      const escalatePermManage = await request(ctx.baseUrl, 'PUT', '/api/admin/roles/3/permissions', {
        token: hrLogin.token,
        body: { permission_ids: [6] },
      });
      assert.equal(escalatePermManage.status, 403);

      // 4. Grant unheld standard permission (billing.manage = 10) to role 3 -> 403 FORBIDDEN
      const escalateUnheld = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/permissions', {
        token: hrLogin.token,
        body: { permission_id: 10 },
      });
      assert.equal(escalateUnheld.status, 403);

      // 5. Granting held non-core permission (reports.view = 8) to non-admin role 3 -> 200 OK
      const assignHeldOk = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/permissions', {
        token: hrLogin.token,
        body: { permission_id: 8 },
      });
      assert.equal(assignHeldOk.status, 200);

      // Confirm all 6 blocked attempts were logged in audit_logs
      const blockedLogs = ctx.mockDb.getState().audit_logs.filter((a) => {
        const parsed = a.new_value ? JSON.parse(a.new_value) : {};
        return a.user_id === 3 && parsed.outcome === 'blocked';
      });
      assert.equal(blockedLogs.length, 6);
    });

    it('blocks non-admin with permissions.manage from removing protected or unheld permissions while allowing held non-core changes', async () => {
      const state = ctx.mockDb.getState();
      // Give receptionist (role 2) permissions.manage (6) and reports.view (8)
      state.role_permissions.push({ role_id: 2, permission_id: 6 }, { role_id: 2, permission_id: 8 });
      // Nurse (role 3) holds protected users.view (1), held reports.view (8), and unheld billing.manage (10)
      state.role_permissions.push(
        { role_id: 3, permission_id: 1 },
        { role_id: 3, permission_id: 8 },
        { role_id: 3, permission_id: 10 }
      );

      const hrLogin = await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123');

      // 1. Non-admin cannot remove protected core perm (users.view=1) from role 3 via DELETE
      const delCore = await request(ctx.baseUrl, 'DELETE', '/api/admin/roles/3/permissions/1', {
        token: hrLogin.token,
      });
      assert.equal(delCore.status, 403);
      assert.equal(delCore.json.error.code, 'FORBIDDEN');

      // 2. Non-admin cannot remove unheld perm (billing.manage=10) from role 3 via DELETE
      const delUnheld = await request(ctx.baseUrl, 'DELETE', '/api/admin/roles/3/permissions/10', {
        token: hrLogin.token,
      });
      assert.equal(delUnheld.status, 403);
      assert.equal(delUnheld.json.error.code, 'FORBIDDEN');

      // 3. Non-admin cannot remove protected/unheld perms via PUT replaceRolePermissions
      const putStrip = await request(ctx.baseUrl, 'PUT', '/api/admin/roles/3/permissions', {
        token: hrLogin.token,
        body: { permission_ids: [8] },
      });
      assert.equal(putStrip.status, 403);
      assert.equal(putStrip.json.error.code, 'FORBIDDEN');

      // 4. Non-admin CAN remove a held non-core permission (reports.view=8) while keeping [1, 10]
      const putRemoveHeldOk = await request(ctx.baseUrl, 'PUT', '/api/admin/roles/3/permissions', {
        token: hrLogin.token,
        body: { permission_ids: [1, 10] },
      });
      assert.equal(putRemoveHeldOk.status, 200);
      assert.equal(
        ctx.mockDb.getState().role_permissions.some((rp) => rp.role_id === 3 && rp.permission_id === 8),
        false
      );

      // 5. Blocked attempts persisted outside rolled-back transactions
      const blockedLogs = ctx.mockDb.getState().audit_logs.filter((a) => {
        const parsed = a.new_value ? JSON.parse(a.new_value) : {};
        return a.user_id === 3 && parsed.outcome === 'blocked';
      });
      assert.equal(blockedLogs.length, 3);
    });

    it('blocks post-middleware mid-flight actor privilege revocation inside service transactions (mock interleaving)', async () => {
      // NOTE: This test simulates post-middleware state change via mockDb transaction hook;
      // it verifies service-layer re-checks and blocked audit persistence, NOT InnoDB row locking.
      const admin2Login = await loginAs(ctx.baseUrl, 'admin2@stmichel.rw', 'AdminTest123');
      const state = ctx.mockDb.getState();
      // Grant nurse role (3) users.create (2), users.update (3), roles.manage (5) so user 2 passes middleware only via nurse role once admin is stripped
      state.role_permissions.push(
        { role_id: 3, permission_id: 2 },
        { role_id: 3, permission_id: 3 },
        { role_id: 3, permission_id: 5 },
        { role_id: 3, permission_id: 6 }
      );

      // 1. Mid-flight admin role revocation before createUser transaction lock -> 403 ADMIN_REQUIRED
      ctx.mockDb.setNextTransactionHook((s) => {
        s.user_roles = s.user_roles.filter((ur) => !(ur.user_id === 2 && ur.role_id === 1));
        s.user_roles.push({ user_id: 2, role_id: 3 });
      });
      const createBlocked = await request(ctx.baseUrl, 'POST', '/api/admin/users', {
        token: admin2Login.token,
        body: {
          full_name: 'Race Admin',
          email: 'raceadmin@stmichel.rw',
          password: 'RacePassword123',
          role_ids: [1],
        },
      });
      assert.equal(createBlocked.status, 403);
      assert.equal(createBlocked.json.error.code, 'ADMIN_REQUIRED');

      // 2. Restore admin role? Keep demoted (nurse) and test updateUser on admin target -> 403 ADMIN_REQUIRED
      const updateBlocked = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/1', {
        token: admin2Login.token,
        body: { full_name: 'Hijacked' },
      });
      assert.equal(updateBlocked.status, 403);
      assert.equal(updateBlocked.json.error.code, 'ADMIN_REQUIRED');

      // 3. Re-grant admin transiently and test mid-flight permission revocation on permissions.manage
      ctx.mockDb.getState().user_roles.push({ user_id: 2, role_id: 1 });
      ctx.mockDb.setNextTransactionHook((s) => {
        s.user_roles = s.user_roles.filter((ur) => ur.user_id !== 2);
        s.user_roles.push({ user_id: 2, role_id: 4 }); // doctor lacks permissions.manage
      });
      const permBlocked = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/permissions', {
        token: admin2Login.token,
        body: { permission_id: 8 },
      });
      assert.equal(permBlocked.status, 403);
      assert.equal(permBlocked.json.error.code, 'FORBIDDEN');

      const blockedLogs = ctx.mockDb.getState().audit_logs.filter((a) => {
        const parsed = a.new_value ? JSON.parse(a.new_value) : {};
        return a.user_id === 2 && parsed.outcome === 'blocked';
      });
      assert.equal(blockedLogs.length, 3);
    });
  });

  describe('C. Protected System Role Guard, LIKE Escaping & API Security (Findings 5–6)', () => {
    it('Finding 5: createRole rejects all reserved protected and template role names even if absent from DB query', async () => {
      const rolesService = require('../src/services/roles.service');
      assert.equal(rolesService.PROTECTED_SYSTEM_ROLE_NAMES.size, 14);
      assert.equal(rolesService.EDITABLE_TEMPLATE_ROLE_NAMES.size, 19);

      for (const sysRole of [
        'ADMIN',
        'Doctor',
        'pharmacist',
        'cashier',
        'managing_director',
        'clinical_director',
        'director_of_finance',
        'auditor',
        'patient',
        'guardian',
        'accountant',
        'hr_manager',
        'hmis_officer',
      ]) {
        await assert.rejects(
          () => rolesService.createRole({ name: sysRole, actorId: 1 }),
          (err) => err.statusCode === 409 && err.code === 'DUPLICATE_ENTRY'
        );
      }
    });

    it('Finding 5B: cloneRole enforces permissions.manage and anti-escalation guards for non-admin actors', async () => {
      const state = ctx.mockDb.getState();
      // Give receptionist (role 2) roles.manage (5) ONLY (NOT permissions.manage = 6)
      state.role_permissions.push({ role_id: 2, permission_id: 5 });
      // Give nurse (role 3) reports.view (8) + billing.manage (10)
      state.role_permissions.push({ role_id: 3, permission_id: 8 }, { role_id: 3, permission_id: 10 });

      const hrLogin = await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123');

      // 0. While facilities is empty, createRole and cloneRole cannot create globally shared custom roles -> 409 FACILITY_SCOPE_REQUIRED
      const createNoFac = await request(ctx.baseUrl, 'POST', '/api/admin/roles', {
        token: hrLogin.token,
        body: { name: 'accidental_global_custom' },
      });
      assert.equal(createNoFac.status, 409);
      assert.equal(createNoFac.json.error.code, 'FACILITY_SCOPE_REQUIRED');

      const cloneNoFac = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/clone', {
        token: hrLogin.token,
        body: { name: 'cloned_nurse_global_attempt', copy_permissions: false },
      });
      assert.equal(cloneNoFac.status, 409);
      assert.equal(cloneNoFac.json.error.code, 'FACILITY_SCOPE_REQUIRED');

      // Provision facility in live mockDb state to verify clone anti-escalation rules
      ctx.mockDb.getState().facilities.push({ id: 1, code: 'TEST_FAC', name: 'Test Facility', is_active: 1 });

      // 1. Without permissions.manage, cloning a role WITH permissions (copy_permissions=true) is blocked -> 403
      const cloneNoPermManage = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/clone', {
        token: hrLogin.token,
        body: { name: 'cloned_nurse_unauth', copy_permissions: true },
      });
      assert.equal(cloneNoPermManage.status, 403);
      assert.equal(cloneNoPermManage.json.error.code, 'FORBIDDEN');

      // 2. Grant permissions.manage (6) and reports.view (8) to receptionist, NOT billing.manage (10)
      ctx.mockDb.getState().role_permissions.push({ role_id: 2, permission_id: 6 }, { role_id: 2, permission_id: 8 });

      // Cloning nurse (which holds billing.manage) must still fail because actor does not hold billing.manage
      const cloneUnheld = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/clone', {
        token: hrLogin.token,
        body: { name: 'cloned_nurse_unheld', copy_permissions: true },
      });
      assert.equal(cloneUnheld.status, 403);
      assert.equal(cloneUnheld.json.error.code, 'FORBIDDEN');

      // 3. Cloning admin role with copy_permissions=true by non-admin is blocked -> 403
      const cloneAdmin = await request(ctx.baseUrl, 'POST', '/api/admin/roles/1/clone', {
        token: hrLogin.token,
        body: { name: 'cloned_admin_escalation', copy_permissions: true },
      });
      assert.equal(cloneAdmin.status, 403);

      // 4. Cloning with copy_permissions=false (0 permissions copied) succeeds for authorized roles.manage actor
      const cloneEmptyOk = await request(ctx.baseUrl, 'POST', '/api/admin/roles/3/clone', {
        token: hrLogin.token,
        body: { name: 'cloned_nurse_empty', copy_permissions: false },
      });
      assert.equal(cloneEmptyOk.status, 201);
      assert.equal(cloneEmptyOk.json.data.role.permission_count, 0);
    });

    it('Finding 6: search queries escape SQL LIKE wildcards (%, _, and \\) across endpoints and resist SQL injection payloads', async () => {
      const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');

      // Create a department with a literal backslash to test backslash search
      const backslashDept = await request(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: adminLogin.token,
        body: { name: 'Ward\\Alpha', type: 'clinical' },
      });
      assert.equal(backslashDept.status, 201);

      // Search literal '50%' should match 'OPD_50%' ONLY, not 'Administration'
      const pctRes = await request(ctx.baseUrl, 'GET', '/api/admin/departments?search=50%25', {
        token: adminLogin.token,
      });
      assert.equal(pctRes.status, 200);
      assert.equal(pctRes.json.data.departments.length, 1);
      assert.equal(pctRes.json.data.departments[0].name, 'OPD_50%');

      // Search literal '%' should NOT match 'Administration' or 'Ward\Alpha'
      const onlyPct = await request(ctx.baseUrl, 'GET', '/api/admin/departments?search=%25', {
        token: adminLogin.token,
      });
      assert.equal(onlyPct.status, 200);
      assert.equal(onlyPct.json.data.departments.length, 1);

      // Search literal '\' should match 'Ward\Alpha' ONLY
      const backslashSearch = await request(
        ctx.baseUrl,
        'GET',
        `/api/admin/departments?search=${encodeURIComponent('\\')}`,
        { token: adminLogin.token }
      );
      assert.equal(backslashSearch.status, 200);
      assert.equal(backslashSearch.json.data.departments.length, 1);
      assert.equal(backslashSearch.json.data.departments[0].name, 'Ward\\Alpha');

      // Search literal '______' (6 underscores) should match 0 departments (not wildcard 6-char match)
      const underscores = await request(ctx.baseUrl, 'GET', '/api/admin/departments?search=______', {
        token: adminLogin.token,
      });
      assert.equal(underscores.status, 200);
      assert.equal(underscores.json.data.departments.length, 0);

      // Permissions search endpoint escapes wildcards (% and _) cleanly
      const permPctWildcard = await request(ctx.baseUrl, 'GET', '/api/admin/permissions?search=%25', {
        token: adminLogin.token,
      });
      assert.equal(permPctWildcard.status, 200);
      assert.equal(permPctWildcard.json.data.permissions.length, 0);

      const permWildcard = await request(ctx.baseUrl, 'GET', '/api/admin/permissions?search=%5F', {
        token: adminLogin.token,
      });
      assert.equal(permWildcard.status, 200);
      assert.ok(permWildcard.json.data.permissions.some((p) => p.permission_code === 'visits.manage_queue'));
      assert.ok(
        permWildcard.json.data.permissions.every(
          (p) => String(p.permission_code || '').includes('_') || String(p.permission_name || '').includes('_')
        ),
        'Literal underscore search must only match permissions containing a literal underscore'
      );

      const permLiteral = await request(ctx.baseUrl, 'GET', '/api/admin/permissions?search=users.', {
        token: adminLogin.token,
      });
      assert.equal(permLiteral.status, 200);
      assert.equal(permLiteral.json.data.permissions.length, 4);

      // Audit logs search endpoint escapes wildcards and searches actor/reason/table literally
      await request(ctx.baseUrl, 'POST', '/api/admin/roles/4/permissions', {
        token: adminLogin.token,
        body: { permission_id: 8, reason: 'Granted 100%_report\\access' },
      });
      const auditUnderscore = await request(ctx.baseUrl, 'GET', '/api/admin/audit-logs?search=%5Freport', {
        token: adminLogin.token,
      });
      assert.equal(auditUnderscore.status, 200);
      assert.equal(auditUnderscore.json.data.items.length, 1);

      const auditPct = await request(ctx.baseUrl, 'GET', '/api/admin/audit-logs?search=%25_report', {
        token: adminLogin.token,
      });
      assert.equal(auditPct.status, 200);
      assert.equal(auditPct.json.data.items.length, 1);

      const auditBackslash = await request(
        ctx.baseUrl,
        'GET',
        `/api/admin/audit-logs?search=${encodeURIComponent('report\\access')}`,
        { token: adminLogin.token }
      );
      assert.equal(auditBackslash.status, 200);
      assert.equal(auditBackslash.json.data.items.length, 1);

      // SQL injection payload in search returns 0 matches cleanly (no 500)
      const sqli = await request(
        ctx.baseUrl,
        'GET',
        `/api/admin/users?search=${encodeURIComponent("' OR '1'='1")}`,
        { token: adminLogin.token }
      );
      assert.equal(sqli.status, 200);
      assert.equal(sqli.json.data.items.length, 0);
    });

    it('blocks mass assignment, malformed JSON, and never leaks password_hash', async () => {
      const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');

      assert.equal(JSON.stringify(adminLogin).includes('password_hash'), false);

      const massAssign = await request(ctx.baseUrl, 'PATCH', '/api/admin/users/4', {
        token: adminLogin.token,
        body: { full_name: 'Dr Test', password_hash: '$2a$10$fakehash' },
      });
      assert.equal(massAssign.status, 400);
      assert.equal(massAssign.json.error.code, 'VALIDATION_ERROR');

      const badJson = await request(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: adminLogin.token,
        rawBody: '{bad json',
      });
      assert.equal(badJson.status, 400);
      assert.equal(badJson.json.error.code, 'INVALID_JSON');

      const usersList = await request(ctx.baseUrl, 'GET', '/api/admin/users', {
        token: adminLogin.token,
      });
      assert.equal(usersList.status, 200);
      assert.equal(JSON.stringify(usersList.json).includes('password_hash'), false);
    });

    it('enforces RBAC across unprivileged roles and limits login brute force (429)', async () => {
      const docLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');

      const forbiddenPaths = [
        ['GET', '/api/admin/dashboard/overview'],
        ['GET', '/api/admin/dashboard/revenue'],
        ['GET', '/api/admin/users'],
        ['GET', '/api/admin/roles'],
        ['GET', '/api/admin/permissions'],
        ['GET', '/api/admin/audit-logs'],
        ['POST', '/api/admin/departments'],
      ];
      for (const [m, p] of forbiddenPaths) {
        const res = await request(ctx.baseUrl, m, p, {
          token: docLogin.token,
          body: m === 'POST' ? { name: 'Lab', type: 'lab' } : undefined,
        });
        assert.equal(res.status, 403, `Expected 403 for ${m} ${p}, got ${res.status}`);
      }

      // Authenticated non-admin CAN read basic departments list (without stats)
      const deptList = await request(ctx.baseUrl, 'GET', '/api/admin/departments', {
        token: docLogin.token,
      });
      assert.equal(deptList.status, 200);
      assert.equal(deptList.json.data.departments[0].stats, undefined);

      // Login rate limiter triggers 429 after 10 attempts (1 login above + 9 failed = 10; 11th -> 429)
      for (let i = 0; i < 9; i += 1) {
        const r = await request(ctx.baseUrl, 'POST', '/api/auth/login', {
          body: { email: 'doctor@stmichel.rw', password: 'WrongPassword1' },
        });
        assert.equal(r.status, 401);
      }
      const rateLimited = await request(ctx.baseUrl, 'POST', '/api/auth/login', {
        body: { email: 'doctor@stmichel.rw', password: 'WrongPassword1' },
      });
      assert.equal(rateLimited.status, 429);
      assert.equal(rateLimited.json.error.code, 'TOO_MANY_REQUESTS');
    });

    it('fails closed if non-production environment attempts to configure DB_NAME=medlink', () => {
      const { spawnSync } = require('node:child_process');
      const path = require('node:path');
      const envPath = path.resolve(__dirname, '../src/config/env.js');
      const child = spawnSync(
        process.execPath,
        ['-e', `require(${JSON.stringify(envPath)})`],
        {
          env: {
            ...process.env,
            NODE_ENV: 'development',
            DB_NAME: 'medlink',
            JWT_SECRET: 'test-secret-at-least-32-bytes-long-for-env-check',
          },
          encoding: 'utf8',
        }
      );
      assert.notEqual(child.status, 0);
      assert.match(child.stderr, /Refusing to connect to production database "medlink"/);
    });

    it('enforces dedicated 64-hex MFA_ENCRYPTION_KEY in production and rejects missing-session JWTs', async () => {
      const { spawnSync } = require('node:child_process');
      const path = require('node:path');
      const envPath = path.resolve(__dirname, '../src/config/env.js');
      const runEnvCheck = (extraEnv) =>
        spawnSync(
          process.execPath,
          ['-e', `const e = require(${JSON.stringify(envPath)}); console.log(e.mfa.encryptionKey.length);`],
          {
            env: {
              ...process.env,
              DB_NAME: 'medlink_test',
              JWT_SECRET: 'test-secret-at-least-32-bytes-long-for-env-check',
              ...extraEnv,
            },
            encoding: 'utf8',
          }
        );

      // 1. Production without MFA_ENCRYPTION_KEY -> fails
      const prodMissing = runEnvCheck({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: '' });
      assert.notEqual(prodMissing.status, 0);
      assert.match(prodMissing.stderr, /MFA_ENCRYPTION_KEY must be set to a 64-character hexadecimal string/);

      // 2. Production with short key -> fails
      const prodShort = runEnvCheck({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: 'abcd' });
      assert.notEqual(prodShort.status, 0);

      // 3. Production with non-hex key -> fails
      const prodNonHex = runEnvCheck({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: 'z'.repeat(64) });
      assert.notEqual(prodNonHex.status, 0);

      // 4. Production with valid 64-hex key -> succeeds (32 bytes)
      const validHex = '0123456789abcdef'.repeat(4);
      const prodOk = runEnvCheck({ NODE_ENV: 'production', MFA_ENCRYPTION_KEY: validHex });
      assert.equal(prodOk.status, 0);
      assert.equal(prodOk.stdout.trim(), '32');

      // 5. Missing user_sessions row for valid HS256 JWT -> 401 SESSION_NOT_FOUND
      const orphanToken = jwt.sign({ sub: 1, jti: 'no-session-row-jti', tv: 1 }, TEST_JWT_SECRET, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });
      const res = await request(ctx.baseUrl, 'GET', '/api/auth/me', { token: orphanToken });
      assert.equal(res.status, 401);
      assert.equal(res.json.error.code, 'SESSION_NOT_FOUND');
    });
  });
});
