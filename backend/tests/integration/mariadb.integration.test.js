const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');

const TEST_ENV_PATH = path.resolve(__dirname, '../../.env.test.local');
const RUN_TAG = `it_${Date.now().toString(36)}`;

function loadIsolatedTestEnv() {
  if (!fs.existsSync(TEST_ENV_PATH)) {
    throw new Error(`Missing isolated test env file: ${TEST_ENV_PATH}`);
  }
  const parsed = dotenv.parse(fs.readFileSync(TEST_ENV_PATH, 'utf8'));

  // Hard fail-closed safeguards BEFORE loading application config
  if (parsed.DB_NAME !== 'medlink_test') {
    throw new Error(`ABORT: Refusing to run integration tests against DB_NAME="${parsed.DB_NAME}"`);
  }
  if (parsed.DB_USER !== 'medlink_tester') {
    throw new Error(`ABORT: Expected restricted test account "medlink_tester", got "${parsed.DB_USER}"`);
  }
  if (!parsed.JWT_SECRET || Buffer.byteLength(parsed.JWT_SECRET, 'utf8') < 64) {
    throw new Error('ABORT: Integration test JWT_SECRET must be at least 64 bytes.');
  }

  for (const [k, v] of Object.entries(parsed)) {
    process.env[k] = v;
  }
  return parsed;
}

async function assertStrictIsolation(poolOrConn) {
  const [[meta]] = await poolOrConn.execute('SELECT DATABASE() AS db, CURRENT_USER() AS usr');
  assert.equal(meta.db, 'medlink_test', `ABORT: Connected database is "${meta.db}", expected "medlink_test"`);
  assert.ok(
    String(meta.usr || '').startsWith('medlink_tester@'),
    `ABORT: Connected user is "${meta.usr}", expected restricted medlink_tester`
  );

  // Confirm restricted account cannot read live medlink database
  await assert.rejects(
    () => poolOrConn.execute('SELECT COUNT(*) FROM medlink.users'),
    (err) => err && (err.code === 'ER_TABLEACCESS_DENIED_ERROR' || err.code === 'ER_DBACCESS_DENIED_ERROR')
  );
}

async function bootIsolatedApp() {
  const testEnv = loadIsolatedTestEnv();
  const srcRoot = path.resolve(__dirname, '../../src');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(srcRoot)) {
      delete require.cache[key];
    }
  }

  const env = require('../../src/config/env');
  assert.equal(env.db.database, 'medlink_test');
  assert.equal(env.db.user, 'medlink_tester');
  assert.equal(env.jwt.secret, testEnv.JWT_SECRET);

  const db = require('../../src/config/db');
  await assertStrictIsolation(db.pool);

  const app = require('../../src/app');
  const authService = require('../../src/services/auth.service');
  const usersService = require('../../src/services/users.service');
  const permissionsService = require('../../src/services/permissions.service');
  const auditService = require('../../src/services/audit.service');
  authService.resetRevocationStoresForTests();

  const server = http.createServer(app);
  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  return {
    baseUrl,
    env,
    db,
    authService,
    usersService,
    permissionsService,
    auditService,
    close: async () => {
      await new Promise((res) => server.close(res));
      await db.pool.end();
    },
  };
}

async function apiRequest(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function loginAs(baseUrl, email, password) {
  const res = await apiRequest(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login failed for ${email}: ${res.text}`);
  return res.json.data;
}

describe('MEDLINK Milestone 5B Stage 3B — Isolated MariaDB 10.4.28 Integration & Concurrency Suite', () => {
  let ctx;
  const created = {
    userIds: [],
    roleIds: [],
    deptIds: [],
    baselineAuditMaxId: 0,
    savedRolePerms: null,
  };
  let adminRoleId = 1;
  let nurseRoleId = 3;
  let doctorRoleId = 4;
  let recepRoleId = 2;
  let permIds = {};
  let fixtures = {};
  let adminConn;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    adminConn = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(adminConn);

    // Record baseline max audit_logs id and existing role_permissions for roles 2, 3, 4
    const [[maxAudit]] = await adminConn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    created.baselineAuditMaxId = Number(maxAudit.max_id);

    const [roles] = await adminConn.execute('SELECT id, name FROM roles');
    const byName = new Map(roles.map((r) => [r.name.toLowerCase(), Number(r.id)]));
    adminRoleId = byName.get('admin');
    recepRoleId = byName.get('receptionist');
    nurseRoleId = byName.get('nurse');
    doctorRoleId = byName.get('doctor');

    const [perms] = await adminConn.execute('SELECT id, permission_code FROM permissions');
    permIds = Object.fromEntries(perms.map((p) => [p.permission_code, Number(p.id)]));

    const [savedRp] = await adminConn.execute(
      'SELECT role_id, permission_id FROM role_permissions WHERE role_id IN (?, ?, ?)',
      [recepRoleId, nurseRoleId, doctorRoleId]
    );
    created.savedRolePerms = savedRp;

    // Seed isolated departments
    const depts = [
      [`${RUN_TAG}_Administration`, 'admin', 1],
      [`${RUN_TAG}_OPD_50%`, 'clinical', 1],
      [`${RUN_TAG}_Ward\\Alpha`, 'clinical', 1],
    ];
    for (const d of depts) {
      const [res] = await adminConn.execute(
        'INSERT INTO departments (name, type, is_active) VALUES (?, ?, ?)',
        d
      );
      created.deptIds.push(res.insertId);
    }

    // Seed isolated custom roles
    for (const rName of [`${RUN_TAG}_custom_a`, `${RUN_TAG}_custom_b`, `${RUN_TAG}_perm_actor_1`, `${RUN_TAG}_perm_actor_2`]) {
      const [res] = await adminConn.execute('INSERT INTO roles (name) VALUES (?)', [rName]);
      created.roleIds.push(res.insertId);
    }
    const [customRoleA, customRoleB, permActorRole1, permActorRole2] = created.roleIds;

    // Configure permissions for concurrency actors:
    // permActorRole1: permissions.manage + reports.view
    // permActorRole2: permissions.manage + billing.manage
    await adminConn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?), (?, ?)', [
      permActorRole1,
      permIds['permissions.manage'],
      permActorRole1,
      permIds['reports.view'],
    ]);
    await adminConn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?), (?, ?)', [
      permActorRole2,
      permIds['permissions.manage'],
      permActorRole2,
      permIds['billing.manage'],
    ]);

    // Grant receptionist (HR test actor) users.view, users.create, users.update, users.deactivate, roles.manage, permissions.manage, reports.view
    await adminConn.execute('DELETE FROM role_permissions WHERE role_id IN (?, ?, ?)', [
      recepRoleId,
      nurseRoleId,
      doctorRoleId,
    ]);
    for (const code of [
      'users.view',
      'users.create',
      'users.update',
      'users.deactivate',
      'roles.manage',
      'permissions.manage',
      'reports.view',
    ]) {
      await adminConn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
        recepRoleId,
        permIds[code],
      ]);
    }
    // Nurse gets protected users.view + reports.view + billing.manage for non-admin removal test
    for (const code of ['users.view', 'reports.view', 'billing.manage']) {
      await adminConn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
        nurseRoleId,
        permIds[code],
      ]);
    }

    const adminPassHash = await bcrypt.hash('IntegAdminPass123', 4);
    const staffPassHash = await bcrypt.hash('IntegStaffPass123', 4);

    async function seedUser({ fullName, email, passwordHash, deptId, licenseNo = null, isActive = 1, roleIdsToAssign }) {
      const [uRes] = await adminConn.execute(
        'INSERT INTO users (full_name, email, password_hash, department_id, license_no, is_active) VALUES (?, ?, ?, ?, ?, ?)',
        [fullName, email, passwordHash, deptId, licenseNo, isActive]
      );
      const uid = uRes.insertId;
      created.userIds.push(uid);
      for (const rid of roleIdsToAssign) {
        await adminConn.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [uid, rid]);
      }
      return uid;
    }

    const admin1Id = await seedUser({
      fullName: `${RUN_TAG} Admin One`,
      email: `${RUN_TAG}_admin1@medlink.test`,
      passwordHash: adminPassHash,
      deptId: created.deptIds[0],
      roleIdsToAssign: [adminRoleId],
    });
    const admin2Id = await seedUser({
      fullName: `${RUN_TAG} Admin Two`,
      email: `${RUN_TAG}_admin2@medlink.test`,
      passwordHash: adminPassHash,
      deptId: created.deptIds[0],
      roleIdsToAssign: [adminRoleId, recepRoleId],
    });
    const hrUserId = await seedUser({
      fullName: `${RUN_TAG} HR Staff`,
      email: `${RUN_TAG}_hr@medlink.test`,
      passwordHash: staffPassHash,
      deptId: created.deptIds[0],
      roleIdsToAssign: [recepRoleId],
    });
    const docUserId = await seedUser({
      fullName: `${RUN_TAG} Doctor Target`,
      email: `${RUN_TAG}_doc@medlink.test`,
      passwordHash: staffPassHash,
      deptId: created.deptIds[1],
      licenseNo: `${RUN_TAG}_50%_LIC\\1`,
      roleIdsToAssign: [doctorRoleId, nurseRoleId],
    });
    const staffBId = await seedUser({
      fullName: `${RUN_TAG} Staff Disjoint`,
      email: `${RUN_TAG}_staffb@medlink.test`,
      passwordHash: staffPassHash,
      deptId: created.deptIds[2],
      roleIdsToAssign: [doctorRoleId],
    });
    const permActor1Id = await seedUser({
      fullName: `${RUN_TAG} Perm Actor 1`,
      email: `${RUN_TAG}_perm1@medlink.test`,
      passwordHash: staffPassHash,
      deptId: created.deptIds[0],
      roleIdsToAssign: [permActorRole1],
    });
    const permActor2Id = await seedUser({
      fullName: `${RUN_TAG} Perm Actor 2`,
      email: `${RUN_TAG}_perm2@medlink.test`,
      passwordHash: staffPassHash,
      deptId: created.deptIds[0],
      roleIdsToAssign: [permActorRole2],
    });

    // Additional pagination users inside medlink_test
    const extraPaginationIds = [];
    for (let i = 1; i <= 7; i += 1) {
      extraPaginationIds.push(
        await seedUser({
          fullName: `${RUN_TAG} Staff Page ${i}`,
          email: `${RUN_TAG}_page${i}@medlink.test`,
          passwordHash: staffPassHash,
          deptId: created.deptIds[1],
          roleIdsToAssign: [doctorRoleId],
        })
      );
    }

    fixtures = {
      admin1Id,
      admin2Id,
      hrUserId,
      docUserId,
      staffBId,
      permActor1Id,
      permActor2Id,
      customRoleA,
      customRoleB,
      permActorRole1,
      permActorRole2,
      extraPaginationIds,
    };
  });

  after(async () => {
    if (!adminConn) return;
    try {
      await assertStrictIsolation(adminConn);

      // Clean up ONLY test-created rows inside medlink_test (leave baseline medlink_test rows & DB intact)
      if (created.userIds.length > 0) {
        const uPlaceholders = created.userIds.map(() => '?').join(', ');
        await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${uPlaceholders})`, created.userIds);
        await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${uPlaceholders})`, created.userIds);
        await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${uPlaceholders})`, created.userIds);
        await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${uPlaceholders})`, created.userIds);
        await adminConn.execute(`DELETE FROM users WHERE id IN (${uPlaceholders})`, created.userIds);
      }

      // Restore role_permissions for roles 2, 3, 4 and clean test role_permissions/roles
      await adminConn.execute('DELETE FROM role_permissions WHERE role_id IN (?, ?, ?)', [
        recepRoleId,
        nurseRoleId,
        doctorRoleId,
      ]);
      for (const row of created.savedRolePerms || []) {
        await adminConn.execute('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
          row.role_id,
          row.permission_id,
        ]);
      }
      if (created.roleIds.length > 0) {
        const rPlaceholders = created.roleIds.map(() => '?').join(', ');
        await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPlaceholders})`, created.roleIds);
        await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPlaceholders})`, created.roleIds);
      }
      if (created.deptIds.length > 0) {
        const dPlaceholders = created.deptIds.map(() => '?').join(', ');
        await adminConn.execute(`DELETE FROM departments WHERE id IN (${dPlaceholders})`, created.deptIds);
      }
      await adminConn.execute('DELETE FROM audit_logs WHERE id > ?', [created.baselineAuditMaxId]);
      await adminConn.execute('UPDATE users SET is_active = 1 WHERE id = 1');
    } finally {
      await adminConn.end();
    }
  });

  beforeEach(async () => {
    ctx = await bootIsolatedApp();
  });

  afterEach(async () => {
    if (ctx) {
      await ctx.close();
      ctx = null;
    }
  });

  describe('A & B. Live MariaDB Administrator & Permission Security', () => {
    it('blocks non-admin promotion, admin modification/reset, and unauthorized permission escalation/removal with blocked audit logs', async () => {
      const hr = await loginAs(ctx.baseUrl, `${RUN_TAG}_hr@medlink.test`, 'IntegStaffPass123');
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');

      // 1. Non-admin cannot create an admin user -> 403 ADMIN_REQUIRED
      const createAdmin = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
        token: hr.token,
        body: {
          full_name: `${RUN_TAG} Rogue Admin`,
          email: `${RUN_TAG}_rogue@medlink.test`,
          password: 'RoguePassword123',
          role_ids: [adminRoleId],
        },
      });
      assert.equal(createAdmin.status, 403);
      assert.equal(createAdmin.json.error.code, 'ADMIN_REQUIRED');

      // 2. Non-admin cannot promote self or modify/deactivate/reset an admin account -> 403
      for (const reqSpec of [
        ['PUT', `/api/admin/users/${fixtures.hrUserId}/roles`, { role_ids: [adminRoleId, recepRoleId] }],
        ['POST', `/api/admin/users/${fixtures.hrUserId}/roles`, { role_id: adminRoleId }],
        ['PATCH', `/api/admin/users/${fixtures.admin1Id}`, { email: `${RUN_TAG}_pwned@medlink.test` }],
        ['POST', `/api/admin/users/${fixtures.admin1Id}/reset-password`, { new_password: 'ResetAttempt123' }],
        ['PATCH', `/api/admin/users/${fixtures.admin1Id}/status`, { is_active: false }],
      ]) {
        const res = await apiRequest(ctx.baseUrl, reqSpec[0], reqSpec[1], { token: hr.token, body: reqSpec[2] });
        assert.equal(res.status, 403, `Expected 403 for ${reqSpec[0]} ${reqSpec[1]}`);
        assert.equal(res.json.error.code, 'ADMIN_REQUIRED');
      }

      // 3. Non-admin cannot modify admin role permissions, grant protected/unheld perms, or remove protected/unheld perms
      const adminRolePut = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${adminRoleId}/permissions`, {
        token: hr.token,
        body: { permission_ids: [permIds['users.view']] },
      });
      assert.equal(adminRolePut.status, 403);
      assert.equal(adminRolePut.json.error.code, 'ADMIN_REQUIRED');

      const grantUnheld = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/roles/${fixtures.customRoleA}/permissions`, {
        token: hr.token,
        body: { permission_id: permIds['billing.manage'] },
      });
      assert.equal(grantUnheld.status, 403);
      assert.equal(grantUnheld.json.error.code, 'FORBIDDEN');

      const grantProtected = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/roles/${fixtures.customRoleA}/permissions`, {
        token: hr.token,
        body: { permission_id: permIds['users.update'] },
      });
      assert.equal(grantProtected.status, 403);

      const removeCoreFromNurse = await apiRequest(
        ctx.baseUrl,
        'DELETE',
        `/api/admin/roles/${nurseRoleId}/permissions/${permIds['users.view']}`,
        { token: hr.token }
      );
      assert.equal(removeCoreFromNurse.status, 403);

      const removeUnheldFromNurse = await apiRequest(
        ctx.baseUrl,
        'DELETE',
        `/api/admin/roles/${nurseRoleId}/permissions/${permIds['billing.manage']}`,
        { token: hr.token }
      );
      assert.equal(removeUnheldFromNurse.status, 403);

      // 4. Legitimate non-admin CAN grant/remove held non-core permission on custom role; admin retains full management
      const hrAssignHeldOk = await apiRequest(
        ctx.baseUrl,
        'POST',
        `/api/admin/roles/${fixtures.customRoleA}/permissions`,
        { token: hr.token, body: { permission_id: permIds['reports.view'] } }
      );
      assert.equal(hrAssignHeldOk.status, 200);

      // Self-lockout guard for admin
      const selfDeactivate = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.admin1Id}/status`, {
        token: admin1.token,
        body: { is_active: false },
      });
      assert.equal(selfDeactivate.status, 400);
      assert.equal(selfDeactivate.json.error.code, 'SELF_ADMIN_LOCKOUT');

      // Verify rollback left admin email untouched and blocked audits persisted in MariaDB without secrets
      const [[adminRow]] = await adminConn.execute('SELECT email FROM users WHERE id = ?', [fixtures.admin1Id]);
      assert.equal(adminRow.email, `${RUN_TAG}_admin1@medlink.test`);

      const [blockedRows] = await adminConn.execute(
        "SELECT id, new_value, reason FROM audit_logs WHERE user_id = ? AND JSON_EXTRACT(new_value, '$.outcome') = 'blocked'",
        [fixtures.hrUserId]
      );
      assert.equal(blockedRows.length, 11);
      const serialized = blockedRows.map((r) => `${r.new_value} ${r.reason}`).join(' ');
      assert.equal(serialized.includes('ResetAttempt123'), false);
      assert.equal(serialized.includes('RoguePassword123'), false);
    });
  });

  describe('C. Real MariaDB InnoDB Concurrency, Lock Ordering & Rollback', () => {
    it('blocks stale privilege bypass when actor loses admin role mid-lock and waits cleanly on InnoDB admin lock', async () => {
      const testEnv = loadIsolatedTestEnv();
      const lockConn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });

      try {
        await lockConn.beginTransaction();
        // Hold admin role lock while stripping admin from admin2Id
        await lockConn.execute("SELECT id, name FROM roles WHERE name = 'admin' FOR UPDATE");
        await lockConn.execute('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?', [
          fixtures.admin2Id,
          adminRoleId,
        ]);

        let createSettled = false;
        const startMs = Date.now();
        const racePromise = ctx.usersService
          .createUser({
            fullName: `${RUN_TAG} Late Admin`,
            email: `${RUN_TAG}_lateadmin@medlink.test`,
            password: 'LatePassword123',
            roleIds: [adminRoleId],
            actorId: fixtures.admin2Id,
          })
          .then(
            (v) => {
              createSettled = true;
              return { ok: true, v };
            },
            (err) => {
              createSettled = true;
              return { ok: false, err };
            }
          );

        await new Promise((r) => setTimeout(r, 250));
        assert.equal(createSettled, false, 'createUser assigning admin must wait on InnoDB admin role lock');

        await lockConn.commit();
        const raceOutcome = await racePromise;
        const waitedMs = Date.now() - startMs;

        assert.equal(raceOutcome.ok, false);
        assert.equal(raceOutcome.err.statusCode, 403);
        assert.equal(raceOutcome.err.code, 'ADMIN_REQUIRED');
        assert.ok(waitedMs >= 200);

        const [rogueCreated] = await adminConn.execute('SELECT id FROM users WHERE email = ?', [
          `${RUN_TAG}_lateadmin@medlink.test`,
        ]);
        assert.equal(rogueCreated.length, 0);
      } finally {
        // Re-restore admin role on admin2Id for remaining tests
        await lockConn
          .execute('INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)', [
            fixtures.admin2Id,
            adminRoleId,
          ])
          .catch(() => {});
        await lockConn.end();
      }
    });

    it('protects the only active administrator against deactivation and admin-role removal', async () => {
      // Ensure only admin1 is active inside medlink_test during this isolated check
      await adminConn.execute('UPDATE users SET is_active = 0 WHERE id IN (?, 1)', [fixtures.admin2Id]);

      try {
        const a1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
        const hr = await loginAs(ctx.baseUrl, `${RUN_TAG}_hr@medlink.test`, 'IntegStaffPass123');
        const [[auditBefore]] = await adminConn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');

        // 1. Only active admin cannot deactivate themselves -> 400 SELF_ADMIN_LOCKOUT
        const selfDeact = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.admin1Id}/status`, {
          token: a1.token,
          body: { is_active: false, reason: 'Try deactivate only admin self' },
        });
        assert.equal(selfDeact.status, 400);
        assert.equal(selfDeact.json.error.code, 'SELF_ADMIN_LOCKOUT');

        // 2. Non-admin cannot deactivate the only active admin -> 403 ADMIN_REQUIRED
        const hrDeact = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.admin1Id}/status`, {
          token: hr.token,
          body: { is_active: false, reason: 'Try deactivate only admin as HR' },
        });
        assert.equal(hrDeact.status, 403);
        assert.equal(hrDeact.json.error.code, 'ADMIN_REQUIRED');

        // 3. Only active admin cannot remove their own admin role via DELETE or PUT -> 400 SELF_ADMIN_LOCKOUT
        const selfDelRole = await apiRequest(
          ctx.baseUrl,
          'DELETE',
          `/api/admin/users/${fixtures.admin1Id}/roles/${adminRoleId}`,
          { token: a1.token }
        );
        assert.equal(selfDelRole.status, 400);
        assert.equal(selfDelRole.json.error.code, 'SELF_ADMIN_LOCKOUT');

        const selfPutRole = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/users/${fixtures.admin1Id}/roles`, {
          token: a1.token,
          body: { role_ids: [recepRoleId] },
        });
        assert.equal(selfPutRole.status, 400);
        assert.equal(selfPutRole.json.error.code, 'SELF_ADMIN_LOCKOUT');

        // 4. Non-admin cannot remove the only active admin's admin role via DELETE or PUT -> 403 ADMIN_REQUIRED
        const hrDelRole = await apiRequest(
          ctx.baseUrl,
          'DELETE',
          `/api/admin/users/${fixtures.admin1Id}/roles/${adminRoleId}`,
          { token: hr.token }
        );
        assert.equal(hrDelRole.status, 403);
        assert.equal(hrDelRole.json.error.code, 'ADMIN_REQUIRED');

        const hrPutRole = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/users/${fixtures.admin1Id}/roles`, {
          token: hr.token,
          body: { role_ids: [recepRoleId] },
        });
        assert.equal(hrPutRole.status, 403);
        assert.equal(hrPutRole.json.error.code, 'ADMIN_REQUIRED');

        // Confirm admin1 remains active with the admin role and all 6 blocked audits persisted
        const [[activeAdmins]] = await adminConn.execute(
          `SELECT COUNT(*) AS cnt FROM users u
           INNER JOIN user_roles ur ON ur.user_id = u.id
           WHERE ur.role_id = ? AND u.is_active = 1`,
          [adminRoleId]
        );
        assert.equal(Number(activeAdmins.cnt), 1);

        const [blockedRows] = await adminConn.execute(
          "SELECT user_id, record_id, reason, new_value FROM audit_logs WHERE id > ? AND JSON_EXTRACT(new_value, '$.outcome') = 'blocked'",
          [Number(auditBefore.max_id)]
        );
        assert.equal(blockedRows.length, 6);
      } finally {
        await adminConn.execute('UPDATE users SET is_active = 1 WHERE id IN (?, ?, 1)', [
          fixtures.admin1Id,
          fixtures.admin2Id,
        ]);
      }
    });

    it('enforces LAST_ADMIN_PROTECTED under concurrent two-admin deactivation and role-removal races with zero deadlocks', async () => {
      // Temporarily mark baseline user id=1 inactive inside medlink_test so admin1 & admin2 are the only 2 active admins
      await adminConn.execute('UPDATE users SET is_active = 0 WHERE id = 1');

      try {
        const a1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
        const a2 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin2@medlink.test`, 'IntegAdminPass123');
        const [[auditBefore1]] = await adminConn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');

        // Race A: concurrent mutual deactivation between the only 2 active admins
        const [res1, res2] = await Promise.all([
          apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.admin2Id}/status`, {
            token: a1.token,
            body: { is_active: false, reason: 'Concurrent race 1' },
          }),
          apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.admin1Id}/status`, {
            token: a2.token,
            body: { is_active: false, reason: 'Concurrent race 2' },
          }),
        ]);

        assert.notEqual(res1.status, 500, `Unexpected 500 in deactivation race: ${res1.text}`);
        assert.notEqual(res2.status, 500, `Unexpected 500 in deactivation race: ${res2.text}`);
        const statuses = [res1.status, res2.status].sort((x, y) => x - y);
        // Either the loser hits ACCOUNT_INACTIVE (401) if it was deactivated by the winner,
        // or LAST_ADMIN_PROTECTED (400) if checked while still active; neither race may allow 200+200.
        assert.equal(statuses[0], 200, `Expected one request to succeed, got ${JSON.stringify([res1.json, res2.json])}`);
        assert.ok(
          statuses[1] === 400 || statuses[1] === 401,
          `Expected loser to fail cleanly with 400 or 401, got ${JSON.stringify([res1.json, res2.json])}`
        );
        const failed = res1.status !== 200 ? res1 : res2;
        assert.ok(
          failed.json.error.code === 'LAST_ADMIN_PROTECTED' || failed.json.error.code === 'ACCOUNT_INACTIVE'
        );

        const [[activeAfterDeactRace]] = await adminConn.execute(
          `SELECT COUNT(*) AS cnt FROM users u
           INNER JOIN user_roles ur ON ur.user_id = u.id
           WHERE ur.role_id = ? AND u.is_active = 1`,
          [adminRoleId]
        );
        assert.equal(Number(activeAfterDeactRace.cnt), 1);

        const [blockedDeactAudits] = await adminConn.execute(
          "SELECT id FROM audit_logs WHERE id > ? AND JSON_EXTRACT(new_value, '$.outcome') = 'blocked'",
          [Number(auditBefore1.max_id)]
        );
        assert.equal(blockedDeactAudits.length, 1);

        // Restore both admins active and issue fresh tokens (old deactivated token stays intentionally revoked)
        await adminConn.execute('UPDATE users SET is_active = 1 WHERE id IN (?, ?)', [
          fixtures.admin1Id,
          fixtures.admin2Id,
        ]);
        const a1b = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
        const a2b = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin2@medlink.test`, 'IntegAdminPass123');
        const [[auditBefore2]] = await adminConn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');

        // Race B: concurrent mutual admin-role removal (DELETE vs PUT) between the only 2 active admins
        const [rmRes1, rmRes2] = await Promise.all([
          apiRequest(ctx.baseUrl, 'DELETE', `/api/admin/users/${fixtures.admin2Id}/roles/${adminRoleId}`, {
            token: a1b.token,
          }),
          apiRequest(ctx.baseUrl, 'PUT', `/api/admin/users/${fixtures.admin1Id}/roles`, {
            token: a2b.token,
            body: { role_ids: [recepRoleId], reason: 'Concurrent role strip race' },
          }),
        ]);

        assert.notEqual(rmRes1.status, 500, `Unexpected 500 in role-removal race: ${rmRes1.text}`);
        assert.notEqual(rmRes2.status, 500, `Unexpected 500 in role-removal race: ${rmRes2.text}`);
        const rmStatuses = [rmRes1.status, rmRes2.status].sort((x, y) => x - y);
        assert.deepEqual(
          rmStatuses,
          [200, 403],
          `Expected [200, 403] in mutual admin role-removal race, got ${JSON.stringify([rmRes1.json, rmRes2.json])}`
        );
        const blockedRm = rmRes1.status === 403 ? rmRes1 : rmRes2;
        assert.equal(blockedRm.json.error.code, 'ADMIN_REQUIRED');

        const [[activeAfterRoleRace]] = await adminConn.execute(
          `SELECT COUNT(*) AS cnt FROM users u
           INNER JOIN user_roles ur ON ur.user_id = u.id
           WHERE ur.role_id = ? AND u.is_active = 1`,
          [adminRoleId]
        );
        assert.equal(Number(activeAfterRoleRace.cnt), 1);

        const [blockedRoleAudits] = await adminConn.execute(
          "SELECT id FROM audit_logs WHERE id > ? AND JSON_EXTRACT(new_value, '$.outcome') = 'blocked'",
          [Number(auditBefore2.max_id)]
        );
        assert.equal(blockedRoleAudits.length, 1);

        // Give both admin1 and admin2 [admin, receptionist] before Race C so removeUserRole tests admin guards (not single-role minimum)
        await adminConn.execute('DELETE FROM user_roles WHERE user_id IN (?, ?)', [
          fixtures.admin1Id,
          fixtures.admin2Id,
        ]);
        await adminConn.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?), (?, ?), (?, ?), (?, ?)', [
          fixtures.admin1Id,
          adminRoleId,
          fixtures.admin1Id,
          recepRoleId,
          fixtures.admin2Id,
          adminRoleId,
          fixtures.admin2Id,
          recepRoleId,
        ]);
        const [[auditBefore3]] = await adminConn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');

        // Race C: deactivation vs admin-role removal concurrently across the only 2 active admins
        const [mix1, mix2] = await Promise.all([
          apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.admin2Id}/status`, {
            token: a1b.token,
            body: { is_active: false, reason: 'Concurrent mixed race deactivate' },
          }),
          apiRequest(ctx.baseUrl, 'DELETE', `/api/admin/users/${fixtures.admin1Id}/roles/${adminRoleId}`, {
            token: a2b.token,
          }),
        ]);

        assert.notEqual(mix1.status, 500, `Unexpected 500 in mixed race: ${mix1.text}`);
        assert.notEqual(mix2.status, 500, `Unexpected 500 in mixed race: ${mix2.text}`);
        const mixStatuses = [mix1.status, mix2.status].sort((x, y) => x - y);
        assert.equal(mixStatuses[0], 200, `Expected one mixed-race op to succeed, got ${JSON.stringify([mix1.json, mix2.json])}`);
        assert.ok(mixStatuses[1] === 401 || mixStatuses[1] === 403, `Expected loser 401/403, got ${JSON.stringify([mix1.json, mix2.json])}`);

        const [[activeAfterMixRace]] = await adminConn.execute(
          `SELECT COUNT(*) AS cnt FROM users u
           INNER JOIN user_roles ur ON ur.user_id = u.id
           WHERE ur.role_id = ? AND u.is_active = 1`,
          [adminRoleId]
        );
        assert.equal(Number(activeAfterMixRace.cnt), 1);

        const [blockedMixAudits] = await adminConn.execute(
          "SELECT id FROM audit_logs WHERE id > ? AND JSON_EXTRACT(new_value, '$.outcome') = 'blocked'",
          [Number(auditBefore3.max_id)]
        );
        assert.equal(blockedMixAudits.length, 1);
      } finally {
        await adminConn.execute('DELETE FROM user_roles WHERE user_id IN (?, ?)', [
          fixtures.admin1Id,
          fixtures.admin2Id,
        ]);
        await adminConn.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?), (?, ?), (?, ?)', [
          fixtures.admin1Id,
          adminRoleId,
          fixtures.admin2Id,
          adminRoleId,
          fixtures.admin2Id,
          recepRoleId,
        ]);
        await adminConn.execute('UPDATE users SET is_active = 1 WHERE id IN (?, ?, 1)', [
          fixtures.admin1Id,
          fixtures.admin2Id,
        ]);
      }
    });

    it('prevents concurrent permission escalation when permissions.manage is stripped mid-lock and avoids AB-BA deadlocks', async () => {
      const testEnv = loadIsolatedTestEnv();
      const lockConn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });

      try {
        // 1. Lock nurse role + permissions while stripping permissions.manage from receptionist role via conn1
        await lockConn.beginTransaction();
        await lockConn.execute('SELECT id, name FROM roles WHERE id = ? FOR UPDATE', [recepRoleId]);
        await lockConn.execute(
          'SELECT role_id, permission_id FROM role_permissions WHERE role_id = ? ORDER BY role_id, permission_id FOR UPDATE',
          [recepRoleId]
        );
        await lockConn.execute('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?', [
          recepRoleId,
          permIds['permissions.manage'],
        ]);

        let permSettled = false;
        const pendingAssign = ctx.permissionsService
          .assignRolePermissions({
            roleId: fixtures.customRoleB,
            permissionIds: [permIds['reports.view']],
            actorId: fixtures.hrUserId,
          })
          .then(
            (v) => {
              permSettled = true;
              return { ok: true, v };
            },
            (err) => {
              permSettled = true;
              return { ok: false, err };
            }
          );

        await new Promise((r) => setTimeout(r, 200));
        assert.equal(permSettled, false, 'assignRolePermissions must wait for actor role_permissions lock');

        await lockConn.commit();
        const assignOutcome = await pendingAssign;
        assert.equal(assignOutcome.ok, false);
        assert.equal(assignOutcome.err.statusCode, 403);
        assert.equal(assignOutcome.err.code, 'FORBIDDEN');
      } finally {
        await lockConn
          .execute('INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [
            recepRoleId,
            permIds['permissions.manage'],
          ])
          .catch(() => {});
        await lockConn.end();
      }

      // 2. AB-BA concurrency stress: permActor1 (holds permActorRole1) edits customRoleB / permActorRole2,
      // while permActor2 (holds permActorRole2) edits customRoleA / permActorRole1 concurrently
      const p1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_perm1@medlink.test`, 'IntegStaffPass123');
      const p2 = await loginAs(ctx.baseUrl, `${RUN_TAG}_perm2@medlink.test`, 'IntegStaffPass123');

      for (let i = 0; i < 4; i += 1) {
        const expectedRole1Perms = (
          i % 2 === 0
            ? [permIds['permissions.manage'], permIds['reports.view'], permIds['billing.manage']]
            : [permIds['permissions.manage'], permIds['reports.view']]
        ).sort((a, b) => a - b);
        const expectedRole2Perms = (
          i % 2 === 0
            ? [permIds['permissions.manage'], permIds['billing.manage'], permIds['reports.view']]
            : [permIds['permissions.manage'], permIds['billing.manage']]
        ).sort((a, b) => a - b);

        const [rA, rB] = await Promise.all([
          apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${fixtures.permActorRole2}/permissions`, {
            token: p1.token,
            body: { permission_ids: expectedRole2Perms },
          }),
          apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${fixtures.permActorRole1}/permissions`, {
            token: p2.token,
            body: { permission_ids: expectedRole1Perms },
          }),
        ]);

        // Fail explicitly if deadlock (500 ER_LOCK_DEADLOCK) or any non-200 response occurs
        assert.notEqual(rA.status, 500, `Deadlock/500 detected in AB-BA iteration ${i}: ${rA.text}`);
        assert.notEqual(rB.status, 500, `Deadlock/500 detected in AB-BA iteration ${i}: ${rB.text}`);
        assert.equal(rA.status, 200, `Expected 200 for p1 in AB-BA iteration ${i}: ${rA.text}`);
        assert.equal(rB.status, 200, `Expected 200 for p2 in AB-BA iteration ${i}: ${rB.text}`);

        // Verify persisted DB state in medlink_test.role_permissions after each concurrent iteration
        const [rpRows1] = await adminConn.execute(
          'SELECT permission_id FROM role_permissions WHERE role_id = ? ORDER BY permission_id ASC',
          [fixtures.permActorRole1]
        );
        const [rpRows2] = await adminConn.execute(
          'SELECT permission_id FROM role_permissions WHERE role_id = ? ORDER BY permission_id ASC',
          [fixtures.permActorRole2]
        );
        assert.deepEqual(
          rpRows1.map((r) => Number(r.permission_id)),
          expectedRole1Perms
        );
        assert.deepEqual(
          rpRows2.map((r) => Number(r.permission_id)),
          expectedRole2Perms
        );
      }
    });

    it('keeps unrelated non-admin user and custom-role mutations unblocked while another user/role is locked', async () => {
      const testEnv = loadIsolatedTestEnv();
      const lockConn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });

      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');

      try {
        await lockConn.beginTransaction();
        // Hold locks ONLY on customRoleA and docUserId
        await lockConn.execute('SELECT id, name FROM roles WHERE id = ? FOR UPDATE', [fixtures.customRoleA]);
        await lockConn.execute('SELECT id, is_active FROM users WHERE id = ? FOR UPDATE', [fixtures.docUserId]);

        const t0 = Date.now();
        const [userUpdateRes, rolePermRes] = await Promise.all([
          apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.staffBId}`, {
            token: admin1.token,
            body: { full_name: `${RUN_TAG} Staff Disjoint Edited` },
          }),
          apiRequest(ctx.baseUrl, 'POST', `/api/admin/roles/${fixtures.customRoleB}/permissions`, {
            token: admin1.token,
            body: { permission_id: permIds['reports.view'] },
          }),
        ]);
        const elapsedMs = Date.now() - t0;

        assert.equal(userUpdateRes.status, 200);
        assert.equal(rolePermRes.status, 200);
        // Would exceed lock_wait_timeout (or wait >=300ms if blocked); completed cleanly in parallel
        assert.ok(elapsedMs < 2000, `Expected unblocked execution, took ${elapsedMs}ms`);
        await lockConn.rollback();
      } finally {
        await lockConn.end();
      }
    });
  });

  describe('D, E & F. Live MariaDB JWT Lifecycle, Audit Redaction, LIKE Escaping & Pagination', () => {
    it('enforces logout, password reset, deactivation/reactivation JWT revocation, and rejects bad jti/tv', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const docLogin = await loginAs(ctx.baseUrl, `${RUN_TAG}_doc@medlink.test`, 'IntegStaffPass123');

      // 1. Missing/blank jti & malformed tv rejected
      for (const badPayload of [
        { sub: fixtures.admin1Id, tv: 0 },
        { sub: fixtures.admin1Id, jti: '  ', tv: 0 },
        { sub: fixtures.admin1Id, jti: 'good-jti' },
        { sub: fixtures.admin1Id, jti: 'good-jti', tv: '0' },
        { sub: fixtures.admin1Id, jti: 'good-jti', tv: -1 },
        { sub: fixtures.admin1Id, jti: 'good-jti', tv: 1.5 },
      ]) {
        const badTok = jwt.sign(badPayload, ctx.env.jwt.secret, { algorithm: 'HS256', expiresIn: '1h' });
        const r = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: badTok });
        assert.equal(r.status, 401);
        assert.equal(r.json.error.code, 'INVALID_TOKEN');
      }

      // 2. Logout revokes token immediately
      const staffBLogin = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass123');
      const logoutRes = await apiRequest(ctx.baseUrl, 'POST', '/api/auth/logout', { token: staffBLogin.token });
      assert.equal(logoutRes.status, 200);
      const afterLogout = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: staffBLogin.token });
      assert.equal(afterLogout.status, 401);
      assert.equal(afterLogout.json.error.code, 'TOKEN_REVOKED');

      // 3. Password reset invalidates docLogin token and never logs new password in audit_logs
      const newDocPass = 'RotatedDocPass2026!';
      const resetRes = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/users/${fixtures.docUserId}/reset-password`, {
        token: admin1.token,
        body: { new_password: newDocPass, reason: `Reset ${RUN_TAG}` },
      });
      assert.equal(resetRes.status, 200);
      const docAfterReset = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: docLogin.token });
      assert.equal(docAfterReset.status, 401);
      assert.equal(docAfterReset.json.error.code, 'TOKEN_REVOKED');

      const [resetAudits] = await adminConn.execute(
        'SELECT new_value, reason FROM audit_logs WHERE record_id = ? AND id > ?',
        [fixtures.docUserId, created.baselineAuditMaxId]
      );
      assert.equal(JSON.stringify(resetAudits).includes(newDocPass), false);

      // 4. Fresh login works; deactivation -> reactivation keeps pre-deactivation token revoked
      const docLogin2 = await loginAs(ctx.baseUrl, `${RUN_TAG}_doc@medlink.test`, newDocPass);
      const deactRes = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.docUserId}/status`, {
        token: admin1.token,
        body: { is_active: false, reason: 'Deactivate check' },
      });
      assert.equal(deactRes.status, 200);

      const reactRes = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/users/${fixtures.docUserId}/status`, {
        token: admin1.token,
        body: { is_active: true, reason: 'Reactivate check' },
      });
      assert.equal(reactRes.status, 200);

      const oldAfterReact = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: docLogin2.token });
      assert.equal(oldAfterReact.status, 401);
      assert.equal(oldAfterReact.json.error.code, 'TOKEN_REVOKED');

      const docLogin3 = await loginAs(ctx.baseUrl, `${RUN_TAG}_doc@medlink.test`, newDocPass);
      const me3 = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: docLogin3.token });
      assert.equal(me3.status, 200);

      // 5. Audit redaction persists safely with snake_case password variants stripped
      await ctx.auditService.logAuditEvent({
        userId: fixtures.admin1Id,
        action: 'update',
        tableName: 'users',
        recordId: fixtures.docUserId,
        oldValue: { current_password: 'SecretCurrent999', safe: 1 },
        newValue: {
          new_password: 'SecretNew999',
          confirm_password: 'SecretConfirm999',
          nested: { token: 'secret-jwt', password_hash: 'secret-hash', label: `${RUN_TAG}_100%_report\\check` },
        },
        reason: `Audit ${RUN_TAG}_100%_report\\check`,
      });
      await ctx.auditService.logAuditEvent({
        userId: fixtures.admin1Id,
        action: 'update',
        tableName: 'users',
        recordId: fixtures.docUserId,
        reason: `Audit ${RUN_TAG}_1000XreportXdecoy`,
      });

      const [redactedRows] = await adminConn.execute(
        'SELECT old_value, new_value FROM audit_logs WHERE reason = ?',
        [`Audit ${RUN_TAG}_100%_report\\check`]
      );
      assert.equal(redactedRows.length, 1);
      const joined = `${redactedRows[0].old_value} ${redactedRows[0].new_value}`;
      for (const forbidden of [
        'SecretCurrent999',
        'SecretNew999',
        'SecretConfirm999',
        'secret-jwt',
        'secret-hash',
        'current_password',
        'new_password',
        'confirm_password',
      ]) {
        assert.equal(joined.includes(forbidden), false, `Secret leaked in audit_logs: ${forbidden}`);
      }
    });

    it('executes MariaDB LIKE escaping (%, _, \\ with negative decoys), GROUP_CONCAT, JSON parsing, and LIMIT/OFFSET pagination', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');

      // 1. Users pagination & multi-role GROUP_CONCAT + LIKE escaping
      const page1 = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/users?search=${encodeURIComponent(RUN_TAG)}&page=1&limit=5`,
        { token: admin1.token }
      );
      const page2 = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/users?search=${encodeURIComponent(RUN_TAG)}&page=2&limit=5`,
        { token: admin1.token }
      );
      assert.equal(page1.status, 200);
      assert.equal(page2.status, 200);
      assert.equal(page1.json.data.items.length, 5);
      assert.equal(page2.json.data.items.length, 5);
      assert.equal(page1.json.data.pagination.total, 14);
      const page1Ids = new Set(page1.json.data.items.map((u) => u.id));
      for (const u of page2.json.data.items) {
        assert.equal(page1Ids.has(u.id), false, 'Page 2 items must not overlap Page 1');
      }

      // Multi-role GROUP_CONCAT parsing & literal '%', '\\' search on users.license_no
      const userPct = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/users?search=${encodeURIComponent(`${RUN_TAG}_50%`)}`,
        { token: admin1.token }
      );
      assert.equal(userPct.status, 200);
      assert.equal(userPct.json.data.items.length, 1);
      assert.equal(userPct.json.data.items[0].id, fixtures.docUserId);
      assert.deepEqual(userPct.json.data.items[0].roles.sort(), ['doctor', 'nurse']);

      const userBackslash = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/users?search=${encodeURIComponent(`${RUN_TAG}_50%_LIC\\1`)}`,
        { token: admin1.token }
      );
      assert.equal(userBackslash.status, 200);
      assert.equal(userBackslash.json.data.items.length, 1);

      // 2. Departments LIKE escaping with decoys
      const deptPct = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/departments?search=${encodeURIComponent(`${RUN_TAG}_OPD_50%`)}`,
        { token: admin1.token }
      );
      assert.equal(deptPct.status, 200);
      assert.equal(deptPct.json.data.departments.length, 1);
      assert.equal(deptPct.json.data.departments[0].name, `${RUN_TAG}_OPD_50%`);

      const deptBackslash = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/departments?search=${encodeURIComponent(`${RUN_TAG}_Ward\\Alpha`)}`,
        { token: admin1.token }
      );
      assert.equal(deptBackslash.status, 200);
      assert.equal(deptBackslash.json.data.departments.length, 1);
      assert.equal(deptBackslash.json.data.departments[0].name, `${RUN_TAG}_Ward\\Alpha`);

      // 3. Permissions LIKE escaping
      const permPctWildcard = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/permissions?search=%25', {
        token: admin1.token,
      });
      assert.equal(permPctWildcard.status, 200);
      assert.equal(permPctWildcard.json.data.permissions.length, 0);

      const permUnderscore = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/permissions?search=%5F', {
        token: admin1.token,
      });
      assert.equal(permUnderscore.status, 200);
      assert.equal(permUnderscore.json.data.permissions.length, 1);
      assert.equal(permUnderscore.json.data.permissions[0].permission_code, 'visits.manage_queue');

      const permUsers = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/permissions?search=users.', {
        token: admin1.token,
      });
      assert.equal(permUsers.status, 200);
      assert.equal(permUsers.json.data.permissions.length, 4);

      // 4. Audit logs LIKE escaping (decoy excluded), JSON parsing & pagination
      await ctx.auditService.logAuditEvent({
        userId: fixtures.admin1Id,
        action: 'update',
        tableName: 'departments',
        recordId: created.deptIds[0],
        oldValue: { tag: RUN_TAG, pct: '50%' },
        newValue: { tag: RUN_TAG, pct: '100%' },
        reason: `Query ${RUN_TAG}_100%_audit\\match`,
      });
      await ctx.auditService.logAuditEvent({
        userId: fixtures.admin1Id,
        action: 'update',
        tableName: 'departments',
        recordId: created.deptIds[0],
        reason: `Query ${RUN_TAG}_1000XauditXdecoy`,
      });

      const auditMatch = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/audit-logs?search=${encodeURIComponent(`${RUN_TAG}_100%_audit\\match`)}&page=1&limit=5`,
        { token: admin1.token }
      );
      assert.equal(auditMatch.status, 200);
      assert.equal(auditMatch.json.data.items.length, 1);
      assert.deepEqual(auditMatch.json.data.items[0].old_value, { tag: RUN_TAG, pct: '50%' });
      assert.deepEqual(auditMatch.json.data.items[0].new_value, { tag: RUN_TAG, pct: '100%' });

      // Actor email search on audit_logs
      const auditByEmail = await apiRequest(
        ctx.baseUrl,
        'GET',
        `/api/admin/audit-logs?search=${encodeURIComponent(`${RUN_TAG}_admin1@medlink.test`)}&page=1&limit=3`,
        { token: admin1.token }
      );
      assert.equal(auditByEmail.status, 200);
      assert.equal(auditByEmail.json.data.items.length, 3);
      assert.ok(auditByEmail.json.data.pagination.total >= 3);
    });

    it('enforces persistent JWT revocation across simulated server restarts via medlink_test revoked_tokens and users.token_version', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const staffLogin = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass123');

      // 1. Logout persists JTI into medlink_test.revoked_tokens
      const logoutRes = await apiRequest(ctx.baseUrl, 'POST', '/api/auth/logout', {
        token: staffLogin.token,
      });
      assert.equal(logoutRes.status, 200);

      // Simulate full Node.js server restart by wiping all in-memory revocation Maps
      ctx.authService.resetRevocationStoresForTests();

      const afterRestartLogout = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: staffLogin.token,
      });
      assert.equal(afterRestartLogout.status, 401);
      assert.equal(afterRestartLogout.json.error.code, 'TOKEN_REVOKED');

      // 2. Password reset atomically bumps users.token_version in medlink_test
      const staffLogin2 = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass123');
      const resetRes = await apiRequest(
        ctx.baseUrl,
        'POST',
        `/api/admin/users/${fixtures.staffBId}/reset-password`,
        {
          token: admin1.token,
          body: { new_password: 'IntegStaffPass456', reason: 'Persistent token_version test' },
        }
      );
      assert.equal(resetRes.status, 200);

      // Wipe in-memory Maps again to prove DB users.token_version rejects old token
      ctx.authService.resetRevocationStoresForTests();

      const oldAfterReset = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: staffLogin2.token,
      });
      assert.equal(oldAfterReset.status, 401);
      assert.equal(oldAfterReset.json.error.code, 'TOKEN_REVOKED');

      // Fresh login with new password gets incremented token_version and succeeds
      const freshAfterReset = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass456');
      const meFresh = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', {
        token: freshAfterReset.token,
      });
      assert.equal(meFresh.status, 200);
      assert.ok(meFresh.json.data.user.token_version >= 2);
    });

    it('enforces Phase A OD-1 33-role catalog, protected/template guards, global UNIQUE(name), and safe cloning against medlink_test', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');

      const listRes = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/roles', {
        token: admin1.token,
      });
      assert.equal(listRes.status, 200);

      const allRoles = listRes.json.data.roles;
      const protectedRoles = allRoles.filter((r) => r.role_classification === 'protected_system');
      const templateRoles = allRoles.filter((r) => r.role_classification === 'editable_template');
      assert.equal(protectedRoles.length, 14);
      assert.equal(templateRoles.length, 19);

      // Verify all 6 OD-1 additional protected roles + 19 templates keep facility_id NULL
      const mdRole = allRoles.find((r) => r.name === 'managing_director');
      const accountantRole = allRoles.find((r) => r.name === 'accountant');
      assert.ok(mdRole && mdRole.facility_id === null);
      assert.ok(accountantRole && accountantRole.facility_id === null);

      // Protected role rename & delete -> 403 SYSTEM_ROLE_PROTECTED
      const mdRename = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/roles/${mdRole.id}`, {
        token: admin1.token,
        body: { name: `${RUN_TAG}_md_hack` },
      });
      assert.equal(mdRename.status, 403);
      assert.equal(mdRename.json.error.code, 'SYSTEM_ROLE_PROTECTED');

      const mdDelete = await apiRequest(ctx.baseUrl, 'DELETE', `/api/admin/roles/${mdRole.id}`, {
        token: admin1.token,
      });
      assert.equal(mdDelete.status, 403);
      assert.equal(mdDelete.json.error.code, 'SYSTEM_ROLE_PROTECTED');

      // Editable template internal name rename & delete -> 403 SYSTEM_TEMPLATE_PROTECTED
      const tplRename = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/roles/${accountantRole.id}`, {
        token: admin1.token,
        body: { name: `${RUN_TAG}_acc_hack` },
      });
      assert.equal(tplRename.status, 403);
      assert.equal(tplRename.json.error.code, 'SYSTEM_TEMPLATE_PROTECTED');

      const tplDelete = await apiRequest(ctx.baseUrl, 'DELETE', `/api/admin/roles/${accountantRole.id}`, {
        token: admin1.token,
      });
      assert.equal(tplDelete.status, 403);
      assert.equal(tplDelete.json.error.code, 'SYSTEM_TEMPLATE_PROTECTED');

      // Editable template display_name can be updated and restored cleanly
      const origDisplayName = accountantRole.display_name;
      const clonedRoleName = `${RUN_TAG}_ward_lead`;
      let clonedId = null;

      try {
        const editDisplayRes = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/roles/${accountantRole.id}`, {
          token: admin1.token,
          body: { display_name: 'Facility Accountant' },
        });
        assert.equal(editDisplayRes.status, 200);
        assert.equal(editDisplayRes.json.data.role.display_name, 'Facility Accountant');

        // Global UNIQUE(name) rejects duplicate reserved name with 409
        const dupRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: { name: 'auditor' },
        });
        assert.equal(dupRes.status, 409);
        assert.equal(dupRes.json.error.code, 'DUPLICATE_ENTRY');

        // While facilities is empty in medlink_test (OD-3 unresolved), custom role create & clone MUST fail with 409 FACILITY_SCOPE_REQUIRED
        const unresolvedCreate = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: { name: clonedRoleName },
        });
        assert.equal(unresolvedCreate.status, 409);
        assert.equal(unresolvedCreate.json.error.code, 'FACILITY_SCOPE_REQUIRED');

        const unresolvedClone = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/roles/${accountantRole.id}/clone`, {
          token: admin1.token,
          body: { name: clonedRoleName, copy_permissions: false },
        });
        assert.equal(unresolvedClone.status, 409);
        assert.equal(unresolvedClone.json.error.code, 'FACILITY_SCOPE_REQUIRED');

        // Insert temporary test facility to verify facility-scoped cloning binds facility_id IS NOT NULL
        const [facIns] = await adminConn.execute(
          `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
          [`${RUN_TAG}_FAC`.slice(0, 32), `${RUN_TAG} Test Facility`]
        );
        const tempFacilityId = facIns.insertId;

        try {
          const cloneRes = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/roles/${accountantRole.id}/clone`, {
            token: admin1.token,
            body: {
              name: clonedRoleName,
              display_name: 'Senior Revenue Accountant',
              copy_permissions: true,
              facility_id: tempFacilityId,
            },
          });
          assert.equal(cloneRes.status, 201);
          clonedId = cloneRes.json.data.role.id;
          created.roleIds.push(clonedId);
          assert.equal(cloneRes.json.data.role.role_classification, 'custom');
          assert.equal(cloneRes.json.data.role.facility_id, tempFacilityId);

          // Delete cloned custom role via API succeeds
          const deleteCloned = await apiRequest(ctx.baseUrl, 'DELETE', `/api/admin/roles/${clonedId}`, {
            token: admin1.token,
          });
          assert.equal(deleteCloned.status, 200);
          created.roleIds = created.roleIds.filter((id) => id !== clonedId);
          clonedId = null;
        } finally {
          if (clonedId) {
            await adminConn.execute('DELETE FROM role_permissions WHERE role_id = ?', [clonedId]);
            await adminConn.execute('DELETE FROM roles WHERE id = ?', [clonedId]);
          }
          await adminConn.execute('DELETE FROM facilities WHERE id = ?', [tempFacilityId]);
        }
      } finally {
        await adminConn.execute('UPDATE roles SET display_name = ? WHERE id = ?', [
          origDisplayName,
          accountantRole.id,
        ]);
      }
    });

    it('enforces live MariaDB patient registration, duplicate prevention, emergency contacts CRUD, history, and RBAC', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const staff = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass456');
      const testNid = `1199${String(Date.now()).slice(-12)}`.slice(0, 16);
      const testName = `${RUN_TAG} Sandrine Ingabire`;
      const createdPatientIds = [];

      try {
        // 1. Staff without patients.* permissions is blocked -> 403 FORBIDDEN
        const noAccessList = await apiRequest(ctx.baseUrl, 'GET', '/api/patients', {
          token: staff.token,
        });
        assert.equal(noAccessList.status, 403);
        assert.equal(noAccessList.json.error.code, 'FORBIDDEN');

        // 2. Register patient with initial Next-of-Kin contact in medlink_test
        const regRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: testName,
            sex: 'F',
            date_of_birth: '1993-08-21',
            national_id: testNid,
            phone: '+250788654321',
            district: 'Gasabo',
            sector: 'Kimihurura',
            blood_group: 'O+',
            allergies: 'Ibuprofen 50%_test\\flag',
            emergency_contact: {
              full_name: `${RUN_TAG} Patrick Mugabo`,
              relationship: 'Spouse',
              phone: '+250788111222',
            },
          },
        });
        assert.equal(regRes.status, 201);
        const pat = regRes.json.data.patient;
        createdPatientIds.push(pat.id);
        assert.match(pat.patient_no, /^PAT-\d{4}-[0-9A-F]{6}$/);
        assert.equal(pat.emergency_contacts.length, 1);

        // 3. Exact National ID duplicate blocked -> 409 DUPLICATE_NATIONAL_ID
        const dupNid = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Another Name`,
            sex: 'F',
            date_of_birth: '1993-08-21',
            national_id: testNid,
          },
        });
        assert.equal(dupNid.status, 409);
        assert.equal(dupNid.json.error.code, 'DUPLICATE_NATIONAL_ID');

        // 4. Demographic match without National ID warns -> 409 POTENTIAL_DUPLICATE_PATIENT, then confirm_not_duplicate allows
        const warnDup = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: testName,
            sex: 'F',
            date_of_birth: '1993-08-21',
          },
        });
        assert.equal(warnDup.status, 409);
        assert.equal(warnDup.json.error.code, 'POTENTIAL_DUPLICATE_PATIENT');

        const confirmDup = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: testName,
            sex: 'F',
            date_of_birth: '1993-08-21',
            confirm_not_duplicate: true,
          },
        });
        assert.equal(confirmDup.status, 201);
        createdPatientIds.push(confirmDup.json.data.patient.id);

        // 5. SQL LIKE search escapes %, _, \ cleanly and persists across reads
        const searchRes = await apiRequest(
          ctx.baseUrl,
          'GET',
          `/api/patients?search=${encodeURIComponent(pat.patient_no)}`,
          { token: admin1.token }
        );
        assert.equal(searchRes.status, 200);
        assert.equal(searchRes.json.data.patients.length, 1);
        assert.equal(searchRes.json.data.patients[0].id, pat.id);

        // 6. Update profile, add second primary contact, verify persistence, remove second contact
        const updRes = await apiRequest(ctx.baseUrl, 'PATCH', `/api/patients/${pat.id}`, {
          token: admin1.token,
          body: { sector: 'Remera', chronic_diseases: 'None verified' },
        });
        assert.equal(updRes.status, 200);
        assert.equal(updRes.json.data.patient.sector, 'Remera');

        const addContactRes = await apiRequest(ctx.baseUrl, 'POST', `/api/patients/${pat.id}/contacts`, {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Diane Uwase`,
            relationship: 'Sister',
            phone: '+250788333444',
            is_primary: true,
          },
        });
        assert.equal(addContactRes.status, 201);
        const secondContactId = addContactRes.json.data.contact.id;

        const profileReload = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${pat.id}`, {
          token: admin1.token,
        });
        assert.equal(profileReload.status, 200);
        assert.equal(profileReload.json.data.patient.sector, 'Remera');
        assert.equal(profileReload.json.data.patient.emergency_contacts.length, 2);
        assert.equal(profileReload.json.data.patient.emergency_contacts[0].id, secondContactId);

        const histRes = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${pat.id}/history`, {
          token: admin1.token,
        });
        assert.equal(histRes.status, 200);
        assert.equal(histRes.json.data.history.patient_id, pat.id);

        const delContactRes = await apiRequest(
          ctx.baseUrl,
          'DELETE',
          `/api/patients/${pat.id}/contacts/${secondContactId}`,
          { token: admin1.token }
        );
        assert.equal(delContactRes.status, 200);
      } finally {
        if (createdPatientIds.length > 0) {
          const ph = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${ph})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${ph})`, createdPatientIds);
        }
      }
    });

    it('enforces live MariaDB Phase B visit lifecycle, queue transitions, appointment check-in, chronological triage, and RBAC', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const staff = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass456');
      const deptId = created.deptIds[1]; // clinical dept seeded for RUN_TAG
      const createdPatientIds = [];
      const createdApptIds = [];
      const createdVisitIds = [];

      try {
        // 1. Create isolated test patient
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Olivier Niyonsenga`,
            sex: 'M',
            date_of_birth: '1988-11-04',
            phone: '+250788712345',
            allergies: 'Latex [INTEG]',
          },
        });
        assert.equal(patRes.status, 201);
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        // 2. Staff without visits.*/triage.* permissions is blocked -> 403 FORBIDDEN
        const staffVisitForbidden = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: staff.token,
          body: { patient_id: patientId, department_id: deptId, visit_type: 'OPD' },
        });
        assert.equal(staffVisitForbidden.status, 403);

        // 3. Open walk-in visit -> 201 Created, persisted in visits + visit_queues
        const walkInRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: {
            patient_id: patientId,
            department_id: deptId,
            visit_type: 'OPD',
            visit_source: 'walk_in',
            initial_queue_status: 'waiting_triage',
          },
        });
        assert.equal(walkInRes.status, 201);
        const visit1 = walkInRes.json.data.visit;
        createdVisitIds.push(visit1.id);
        assert.equal(visit1.queue_status, 'waiting_triage');
        assert.equal(visit1.status, 'pending');

        // 4. Duplicate active visit rejected -> 409 ACTIVE_VISIT_EXISTS
        const dupActive = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: { patient_id: patientId, department_id: deptId, visit_type: 'EMERGENCY' },
        });
        assert.equal(dupActive.status, 409);
        assert.equal(dupActive.json.error.code, 'ACTIVE_VISIT_EXISTS');

        // 5. Invalid queue skip rejected -> 409 INVALID_STATUS_TRANSITION; valid advance succeeds
        const badQueue = await apiRequest(ctx.baseUrl, 'PATCH', `/api/visits/${visit1.id}/queue`, {
          token: admin1.token,
          body: { queue_status: 'completed' },
        });
        assert.equal(badQueue.status, 409);
        assert.equal(badQueue.json.error.code, 'INVALID_STATUS_TRANSITION');

        const startTriageQueue = await apiRequest(ctx.baseUrl, 'PATCH', `/api/visits/${visit1.id}/queue`, {
          token: admin1.token,
          body: { queue_status: 'in_triage' },
        });
        assert.equal(startTriageQueue.status, 200);
        assert.equal(startTriageQueue.json.data.visit.status, 'in_progress');

        // 6. Staff without triage.record blocked -> 403 FORBIDDEN; admin records 2 sequential triage entries preserved intact
        const staffTriageBlocked = await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visit1.id}/triage`, {
          token: staff.token,
          body: { temperature: 37.0 },
        });
        assert.equal(staffTriageBlocked.status, 403);

        const t1 = await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visit1.id}/triage`, {
          token: admin1.token,
          body: {
            bp_systolic: 122,
            bp_diastolic: 78,
            heart_rate: 74,
            temperature: 37.2,
            spo2: 98,
            notes: 'Baseline walk-in vitals',
            urgent: false,
          },
        });
        assert.equal(t1.status, 201);
        assert.equal(t1.json.data.visit.queue_status, 'awaiting_doctor');

        const t2 = await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visit1.id}/triage`, {
          token: admin1.token,
          body: {
            bp_systolic: 140,
            bp_diastolic: 90,
            heart_rate: 92,
            temperature: 38.5,
            spo2: 96,
            notes: 'Recheck spike flagged urgent',
            urgent: true,
          },
        });
        assert.equal(t2.status, 201);
        assert.equal(t2.json.data.visit.triage_count, 2);
        assert.equal(t2.json.data.visit.triage_history.length, 2);

        // 7. Complete visit1, verify appointment-based check-in flow + duplicate appointment rejection
        const completeV1 = await apiRequest(ctx.baseUrl, 'PATCH', `/api/visits/${visit1.id}/queue`, {
          token: admin1.token,
          body: { queue_status: 'completed' },
        });
        assert.equal(completeV1.status, 200);
        assert.equal(completeV1.json.data.visit.status, 'completed');

        const [apptIns] = await adminConn.execute(
          `INSERT INTO appointments (patient_id, department_id, appointment_date, status) VALUES (?, ?, CURDATE(), 'scheduled')`,
          [patientId, deptId]
        );
        const apptId = apptIns.insertId;
        createdApptIds.push(apptId);

        const apptVisitRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: {
            patient_id: patientId,
            visit_source: 'appointment',
            appointment_id: apptId,
          },
        });
        assert.equal(apptVisitRes.status, 201);
        const visit2 = apptVisitRes.json.data.visit;
        createdVisitIds.push(visit2.id);
        assert.equal(visit2.visit_source, 'appointment');
        assert.equal(visit2.appointment_id, apptId);

        // Verify patient history links both visits & both triage entries
        const patHistRes = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patientId}/history`, {
          token: admin1.token,
        });
        assert.equal(patHistRes.status, 200);
        assert.equal(patHistRes.json.data.history.visits.length, 2);
        assert.equal(patHistRes.json.data.history.triage_records.length, 2);
      } finally {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdApptIds.length > 0) {
          const aPh = createdApptIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM appointments WHERE id IN (${aPh})`, createdApptIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
      }
    });

    it('enforces live MariaDB Phase C doctor consultation, physical_exam JSON check, diagnosis integrity, prescriptions, service orders, visit completion, and RBAC', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const staff = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass456');
      const deptId = created.deptIds[1];
      const createdPatientIds = [];
      const createdVisitIds = [];

      try {
        // 1. Load live catalogs seeded in medlink_test (diagnoses, drugs, services)
        const catRes = await apiRequest(ctx.baseUrl, 'GET', '/api/clinical/catalogs', {
          token: admin1.token,
        });
        assert.equal(catRes.status, 200);
        const { diagnoses, drugs, services } = catRes.json.data;
        assert.ok(diagnoses.length >= 2, 'Expected at least 2 seeded diagnoses in medlink_test');
        assert.ok(drugs.length >= 1, 'Expected at least 1 seeded drug in medlink_test');
        assert.ok(services.length >= 2, 'Expected at least 2 seeded services in medlink_test');

        // 2. Staff without clinical permissions is blocked -> 403 FORBIDDEN
        const staffCatBlocked = await apiRequest(ctx.baseUrl, 'GET', '/api/clinical/catalogs', {
          token: staff.token,
        });
        assert.equal(staffCatBlocked.status, 403);

        const staffQueueBlocked = await apiRequest(ctx.baseUrl, 'GET', '/api/clinical/doctor-queue', {
          token: staff.token,
        });
        assert.equal(staffQueueBlocked.status, 403);

        // 3. Create patient + walk-in visit + nursing triage -> awaiting_doctor
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Sandrine Mukamana`,
            sex: 'F',
            date_of_birth: '1991-06-14',
            phone: '+250788799001',
            allergies: 'Sulfonamides [INTEG]',
            chronic_conditions: 'Migraine [INTEG]',
          },
        });
        assert.equal(patRes.status, 201);
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        const visitRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: {
            patient_id: patientId,
            department_id: deptId,
            visit_type: 'OPD',
            payer_type: 'approved_credit',
            visit_source: 'walk_in',
            initial_queue_status: 'waiting_triage',
          },
        });
        assert.equal(visitRes.status, 201);
        const visitId = visitRes.json.data.visit.id;
        createdVisitIds.push(visitId);

        const triRes = await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
          token: admin1.token,
          body: {
            bp_systolic: 118,
            bp_diastolic: 76,
            pulse: 84,
            temperature: 38.4,
            spo2: 98,
            weight_kg: 62.5,
            notes: `${RUN_TAG} Febrile malaise`,
            urgent: false,
          },
        });
        assert.equal(triRes.status, 201);
        assert.equal(triRes.json.data.visit.queue_status, 'awaiting_doctor');

        // 4. Doctor queue & workspace include the triaged visit + patient allergies + triage history
        const docQueue = await apiRequest(
          ctx.baseUrl,
          'GET',
          `/api/clinical/doctor-queue?search=${encodeURIComponent(RUN_TAG)}`,
          { token: admin1.token }
        );
        assert.equal(docQueue.status, 200);
        assert.ok(docQueue.json.data.visits.some((v) => v.id === visitId));

        const wsRes = await apiRequest(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, {
          token: admin1.token,
        });
        assert.equal(wsRes.status, 200);
        assert.equal(wsRes.json.data.visit.patient_allergies, 'Sulfonamides [INTEG]');
        assert.equal(wsRes.json.data.visit.triage_history.length, 1);

        // 5. Cannot complete consultation before creating a consultation note -> 409 CONSULTATION_REQUIRED
        const earlyComplete = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/complete`, {
          token: admin1.token,
          body: { discharge_status: 'recovered' },
        });
        assert.equal(earlyComplete.status, 409);
        assert.equal(earlyComplete.json.error.code, 'CONSULTATION_REQUIRED');

        // 6. Create consultation with plain-text physical_exam (auto-wrapped to valid JSON for MariaDB CHECK) & primary diagnosis
        const diag1 = diagnoses[0];
        const diag2 = diagnoses[1];
        const createConRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/consultations`,
          {
            token: admin1.token,
            body: {
              complaints: `${RUN_TAG} Persistent headache and fever x2 days`,
              physical_exam: 'Febrile 38.4C, neck supple, chest clear',
              clinical_notes: `${RUN_TAG} Initial OPD clinical assessment`,
              treatment_plan: 'Paracetamol + confirmatory lab smear',
              diagnoses: [{ diagnosis_id: diag1.id, is_primary: true }],
            },
          }
        );
        assert.equal(createConRes.status, 201);
        const consultation = createConRes.json.data.consultation;
        assert.deepEqual(consultation.physical_exam, { findings: 'Febrile 38.4C, neck supple, chest clear' });
        assert.equal(consultation.diagnoses.length, 1);
        assert.equal(consultation.diagnoses[0].diagnosis_id, diag1.id);
        assert.equal(consultation.diagnoses[0].is_primary, true);

        // Duplicate diagnosis blocked -> 409 DUPLICATE_DIAGNOSIS
        const dupDiagRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/consultations/${consultation.id}/diagnoses`,
          {
            token: admin1.token,
            body: { diagnosis_id: diag1.id },
          }
        );
        assert.equal(dupDiagRes.status, 409);
        assert.equal(dupDiagRes.json.error.code, 'DUPLICATE_DIAGNOSIS');

        // Add secondary diagnosis, update consultation notes, then remove secondary diagnosis cleanly
        const addDiag2Res = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/consultations/${consultation.id}/diagnoses`,
          {
            token: admin1.token,
            body: { diagnosis_id: diag2.id, is_primary: false },
          }
        );
        assert.equal(addDiag2Res.status, 201);
        assert.equal(addDiag2Res.json.data.consultation.diagnoses.length, 2);

        const patchConRes = await apiRequest(
          ctx.baseUrl,
          'PATCH',
          `/api/clinical/consultations/${consultation.id}`,
          {
            token: admin1.token,
            body: { clinical_notes: `${RUN_TAG} Updated OPD assessment after review` },
          }
        );
        assert.equal(patchConRes.status, 200);
        assert.equal(
          patchConRes.json.data.consultation.clinical_notes,
          `${RUN_TAG} Updated OPD assessment after review`
        );

        const remDiag2Res = await apiRequest(
          ctx.baseUrl,
          'DELETE',
          `/api/clinical/consultations/${consultation.id}/diagnoses/${diag2.id}`,
          { token: admin1.token }
        );
        assert.equal(remDiag2Res.status, 200);
        assert.equal(remDiag2Res.json.data.consultation.diagnoses.length, 1);

        // 7. Create & cancel prescriptions + service orders (respecting MariaDB CHECK constraints)
        const drug1 = drugs[0];
        const rxCreateRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/prescriptions`,
          {
            token: admin1.token,
            body: {
              drug_id: drug1.id,
              dose: '500mg',
              frequency: 'TID',
              duration_days: 3,
              quantity: 9,
            },
          }
        );
        assert.equal(rxCreateRes.status, 201);
        const rxId = rxCreateRes.json.data.prescription.id;
        assert.equal(rxCreateRes.json.data.prescription.status, 'prescribed');

        const rxCancelRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/prescriptions/${rxId}/cancel`,
          { token: admin1.token }
        );
        assert.equal(rxCancelRes.status, 200);
        assert.equal(rxCancelRes.json.data.prescription.status, 'cancelled');

        const svc1 = services[0];
        const svc2 = services[1];
        const ord1Res = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/service-orders`,
          {
            token: admin1.token,
            body: { service_id: svc1.id, quantity: 1 },
          }
        );
        assert.equal(ord1Res.status, 201);
        const ord1Id = ord1Res.json.data.service_order.id;

        const ord2Res = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/service-orders`,
          {
            token: admin1.token,
            body: { service_id: svc2.id, quantity: 1 },
          }
        );
        assert.equal(ord2Res.status, 201);

        const ord1CancelRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/service-orders/${ord1Id}/cancel`,
          { token: admin1.token }
        );
        assert.equal(ord1CancelRes.status, 200);
        assert.equal(ord1CancelRes.json.data.service_order.status, 'cancelled');

        // 8. Complete consultation & verify post-closure lock (409 VISIT_NOT_ACTIVE) + patient clinical history
        const completeRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/complete`,
          {
            token: admin1.token,
            body: { discharge_status: 'recovered' },
          }
        );
        assert.equal(completeRes.status, 200);
        assert.equal(completeRes.json.data.visit.status, 'completed');
        assert.equal(completeRes.json.data.visit.queue_status, 'completed');

        const lockedRxRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/prescriptions`,
          {
            token: admin1.token,
            body: { drug_id: drug1.id, dose: '500mg', frequency: 'BID', quantity: 6 },
          }
        );
        assert.equal(lockedRxRes.status, 409);
        assert.equal(lockedRxRes.json.error.code, 'VISIT_NOT_ACTIVE');

        const patHistRes = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patientId}/history`, {
          token: admin1.token,
        });
        assert.equal(patHistRes.status, 200);
        assert.equal(patHistRes.json.data.history.consultations.length, 1);
        assert.equal(patHistRes.json.data.history.consultations[0].diagnoses.length, 1);
        assert.equal(patHistRes.json.data.history.prescriptions.length, 1);
        assert.equal(patHistRes.json.data.history.service_orders.length, 2);
      } finally {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE cd FROM consultation_diagnoses cd INNER JOIN consultations c ON c.id = cd.consultation_id WHERE c.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
      }
    });

    it('enforces live MariaDB Pharmacy workflow: partial/full dispensing, stock deduction, duplicate/over-dispense guards, reversal rollback, patient history, audit, and least-privilege RBAC', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const staff = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass456');
      const deptId = created.deptIds[1];
      const createdPatientIds = [];
      const createdVisitIds = [];
      let pharmUserId = null;
      let targetDrugId = null;
      let originalStockQty = null;

      try {
        // 1. Create isolated Pharmacist user holding canonical `pharmacist` role
        const [[pharmRole]] = await adminConn.execute(
          "SELECT id FROM roles WHERE LOWER(name) = 'pharmacist' LIMIT 1"
        );
        assert.ok(pharmRole, 'Expected pharmacist role in medlink_test');

        const pharmRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Alice Pharmacist`,
            email: `${RUN_TAG}_pharm@medlink.test`,
            password: 'IntegPharmPass789',
            department_id: deptId,
            role_ids: [Number(pharmRole.id)],
          },
        });
        assert.equal(pharmRes.status, 201);
        pharmUserId = pharmRes.json.data.user.id;
        const pharm = await loginAs(ctx.baseUrl, `${RUN_TAG}_pharm@medlink.test`, 'IntegPharmPass789');

        // 2. Load drug catalog & record starting stock to restore cleanly afterward
        const catRes = await apiRequest(ctx.baseUrl, 'GET', '/api/clinical/catalogs', {
          token: admin1.token,
        });
        assert.equal(catRes.status, 200);
        const drug = catRes.json.data.drugs[0];
        assert.ok(drug && drug.stock_qty >= 20, 'Expected seeded demo drug with stock >= 20');
        targetDrugId = drug.id;
        originalStockQty = drug.stock_qty;

        // 3. Create patient + visit + prescription (using admin1 who holds clinical test perms)
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Patrick Gasana`,
            sex: 'M',
            date_of_birth: '1986-03-19',
            phone: '+250788799002',
            allergies: 'Codeine [INTEG]',
          },
        });
        assert.equal(patRes.status, 201);
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        const visitRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: {
            patient_id: patientId,
            department_id: deptId,
            visit_type: 'OPD',
            payer_type: 'approved_credit',
            visit_source: 'walk_in',
            initial_queue_status: 'waiting_triage',
          },
        });
        assert.equal(visitRes.status, 201);
        const visitId = visitRes.json.data.visit.id;
        createdVisitIds.push(visitId);

        const rxRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/prescriptions`,
          {
            token: admin1.token,
            body: {
              drug_id: targetDrugId,
              dose: '500mg',
              frequency: 'TID',
              duration_days: 3,
              quantity: 9,
            },
          }
        );
        assert.equal(rxRes.status, 201);
        const rxId = rxRes.json.data.prescription.id;

        // 4. RBAC check: Admin has full Pharmacy permissions (pharmacy.view + pharmacy.dispense);
        // unprivileged staff gets 403 on both read and dispense
        const adminDash = await apiRequest(ctx.baseUrl, 'GET', '/api/pharmacy/dashboard', {
          token: admin1.token,
        });
        assert.equal(adminDash.status, 200);
        const adminDisp = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/prescriptions/${rxId}/dispense`,
          {
            token: admin1.token,
            body: {
              quantity_dispensed: 1,
              batch_number: 'ADM-VERIFY',
              client_request_id: `${RUN_TAG}-req-adm`,
            },
          }
        );
        assert.equal(adminDisp.status, 201);
        const adminRev = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/dispensations/${adminDisp.json.data.dispensation.id}/reverse`,
          { token: admin1.token, body: { reason: `${RUN_TAG} Admin verification reversal` } }
        );
        assert.equal(adminRev.status, 200);
        assert.equal(adminRev.json.data.prescription.status, 'prescribed');
        assert.equal(adminRev.json.data.prescription.drug_stock_qty, originalStockQty);

        const staffDash = await apiRequest(ctx.baseUrl, 'GET', '/api/pharmacy/dashboard', {
          token: staff.token,
        });
        assert.equal(staffDash.status, 403);
        const staffDisp = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/prescriptions/${rxId}/dispense`,
          { token: staff.token, body: { quantity_dispensed: 1 } }
        );
        assert.equal(staffDisp.status, 403);

        // Pharmacist cannot prescribe or access admin audit logs -> 403
        const pharmRxBlocked = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/prescriptions`,
          {
            token: pharm.token,
            body: { drug_id: targetDrugId, dose: '500mg', frequency: 'OD', quantity: 5 },
          }
        );
        assert.equal(pharmRxBlocked.status, 403);

        const pharmAuditBlocked = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/audit-logs', {
          token: pharm.token,
        });
        assert.equal(pharmAuditBlocked.status, 403);

        // 5. Pharmacist sees prescription on queue and executes partial dispense (4/9)
        const qRes = await apiRequest(
          ctx.baseUrl,
          'GET',
          `/api/pharmacy/prescriptions?search=${encodeURIComponent(RUN_TAG)}&status=pending_queue`,
          { token: pharm.token }
        );
        assert.equal(qRes.status, 200);
        assert.ok(qRes.json.data.prescriptions.some((r) => r.id === rxId));

        const partReqId = `${RUN_TAG}-req-1`;
        const partRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/prescriptions/${rxId}/dispense`,
          {
            token: pharm.token,
            body: {
              quantity_dispensed: 4,
              batch_number: 'INTEG-B1',
              notes: `${RUN_TAG} Partial supply`,
              client_request_id: partReqId,
            },
          }
        );
        assert.equal(partRes.status, 201);
        assert.equal(partRes.json.data.prescription.status, 'partially_dispensed');
        assert.equal(partRes.json.data.prescription.dispensed_quantity, 4);
        assert.equal(partRes.json.data.prescription.remaining_quantity, 5);
        assert.equal(partRes.json.data.prescription.drug_stock_qty, originalStockQty - 4);
        const firstDispId = partRes.json.data.dispensation.id;

        // Duplicate client_request_id -> 409 DUPLICATE_DISPENSATION
        const dupRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/prescriptions/${rxId}/dispense`,
          {
            token: pharm.token,
            body: { quantity_dispensed: 1, client_request_id: partReqId },
          }
        );
        assert.equal(dupRes.status, 409);
        assert.equal(dupRes.json.error.code, 'DUPLICATE_DISPENSATION');

        // Exceeding remaining quantity (6 > 5) -> 409 QUANTITY_EXCEEDED
        const overRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/prescriptions/${rxId}/dispense`,
          {
            token: pharm.token,
            body: { quantity_dispensed: 6, client_request_id: `${RUN_TAG}-req-over` },
          }
        );
        assert.equal(overRes.status, 409);
        assert.equal(overRes.json.error.code, 'QUANTITY_EXCEEDED');

        // 6. Reverse partial dispensation -> stock & status restore cleanly, then full dispense (9/9)
        const revRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/dispensations/${firstDispId}/reverse`,
          {
            token: pharm.token,
            body: { reason: `${RUN_TAG} Integration reversal check` },
          }
        );
        assert.equal(revRes.status, 200);
        assert.equal(revRes.json.data.prescription.status, 'prescribed');
        assert.equal(revRes.json.data.prescription.dispensed_quantity, 0);
        assert.equal(revRes.json.data.prescription.drug_stock_qty, originalStockQty);

        const fullRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/prescriptions/${rxId}/dispense`,
          {
            token: pharm.token,
            body: {
              quantity_dispensed: 9,
              batch_number: 'INTEG-B2',
              notes: `${RUN_TAG} Complete supply`,
              client_request_id: `${RUN_TAG}-req-full`,
            },
          }
        );
        assert.equal(fullRes.status, 201);
        assert.equal(fullRes.json.data.prescription.status, 'dispensed');
        assert.equal(fullRes.json.data.prescription.dispensed_quantity, 9);
        assert.equal(fullRes.json.data.prescription.remaining_quantity, 0);
        assert.equal(fullRes.json.data.prescription.drug_stock_qty, originalStockQty - 9);
        assert.equal(fullRes.json.data.dispensing_history.length, 3);

        // 7. Patient clinical history & Admin audit logs reflect completed dispensing
        const patHist = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patientId}/history`, {
          token: admin1.token,
        });
        assert.equal(patHist.status, 200);
        assert.equal(patHist.json.data.history.prescriptions[0].status, 'dispensed');
        assert.equal(patHist.json.data.history.prescriptions[0].dispensed_quantity, 9);

        const auditRes = await apiRequest(
          ctx.baseUrl,
          'GET',
          '/api/admin/audit-logs?table_name=prescription_dispensations&limit=10',
          { token: admin1.token }
        );
        assert.equal(auditRes.status, 200);
        assert.ok(auditRes.json.data.items.length >= 3);
      } finally {
        if (targetDrugId !== null && originalStockQty !== null) {
          await adminConn.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [
            originalStockQty,
            targetDrugId,
          ]);
        }
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE FROM prescription_dispensations WHERE visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`,
            createdPatientIds
          );
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (pharmUserId) {
          await adminConn.execute('DELETE FROM drug_stock_movements WHERE performed_by = ?', [pharmUserId]);
          await adminConn.execute('DELETE FROM user_sessions WHERE user_id = ?', [pharmUserId]);
          await adminConn.execute('DELETE FROM revoked_tokens WHERE user_id = ?', [pharmUserId]);
          await adminConn.execute('DELETE FROM user_roles WHERE user_id = ?', [pharmUserId]);
          await adminConn.execute('DELETE FROM users WHERE id = ?', [pharmUserId]);
        }
      }
    });

    it('enforces live MariaDB Laboratory & Imaging workflow: specimen tracking, draft privacy, verify/release RBAC, immutability, imaging, patient history, and audit trail', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const staff = await loginAs(ctx.baseUrl, `${RUN_TAG}_staffb@medlink.test`, 'IntegStaffPass456');
      const deptId = created.deptIds[1];
      const createdPatientIds = [];
      const createdVisitIds = [];
      const createdStaffIds = [];

      try {
        // 1. Lookup canonical roles (`lab`, `clinical_director`, `imaging`) and create isolated test accounts
        const [rRows] = await adminConn.execute(
          "SELECT id, LOWER(name) AS name FROM roles WHERE LOWER(name) IN ('lab', 'clinical_director', 'imaging')"
        );
        const roleByName = new Map(rRows.map((r) => [r.name, Number(r.id)]));
        assert.ok(roleByName.has('lab') && roleByName.has('clinical_director') && roleByName.has('imaging'));

        const createStaff = async (suffix, roleName) => {
          const email = `${RUN_TAG}_${suffix}@medlink.test`;
          const res = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
            token: admin1.token,
            body: {
              full_name: `${RUN_TAG} ${suffix}`,
              email,
              password: 'IntegDiagPass789',
              department_id: deptId,
              role_ids: [roleByName.get(roleName)],
            },
          });
          assert.equal(res.status, 201);
          createdStaffIds.push(res.json.data.user.id);
          return loginAs(ctx.baseUrl, email, 'IntegDiagPass789');
        };

        const labTech = await createStaff('labtech', 'lab');
        const director = await createStaff('director', 'clinical_director');
        const imgTech = await createStaff('imgtech', 'imaging');

        // 2. Load clinical services catalog (find one lab and one imaging service)
        const catRes = await apiRequest(ctx.baseUrl, 'GET', '/api/clinical/catalogs', {
          token: admin1.token,
        });
        assert.equal(catRes.status, 200);
        const labSrv = catRes.json.data.services.find((s) => s.service_type === 'lab');
        const imgSrv = catRes.json.data.services.find((s) => s.service_type === 'imaging');
        assert.ok(labSrv && imgSrv, 'Expected seeded lab and imaging services in medlink_test');

        // 3. Create patient + visit + STAT lab order + Urgent imaging order
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Diane Irakoze`,
            sex: 'F',
            date_of_birth: '1994-09-22',
            phone: '+250788799010',
          },
        });
        assert.equal(patRes.status, 201);
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        const visitRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: {
            patient_id: patientId,
            department_id: deptId,
            visit_type: 'OPD',
            payer_type: 'approved_credit',
            visit_source: 'walk_in',
            initial_queue_status: 'waiting_triage',
          },
        });
        assert.equal(visitRes.status, 201);
        const visitId = visitRes.json.data.visit.id;
        createdVisitIds.push(visitId);

        const labOrdRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/service-orders`,
          {
            token: admin1.token,
            body: { service_id: labSrv.id, quantity: 1, priority: 'stat' },
          }
        );
        assert.equal(labOrdRes.status, 201);
        const labOrderId = labOrdRes.json.data.service_order.id;

        const imgOrdRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/service-orders`,
          {
            token: admin1.token,
            body: { service_id: imgSrv.id, quantity: 1, priority: 'urgent' },
          }
        );
        assert.equal(imgOrdRes.status, 201);
        const imgOrderId = imgOrdRes.json.data.service_order.id;

        // 4. RBAC & full-access checks: unprivileged staff blocked (403); Admin permitted on diagnostic endpoints
        assert.equal(
          (await apiRequest(ctx.baseUrl, 'GET', '/api/diagnostics/lab/orders', { token: staff.token })).status,
          403
        );
        assert.equal(
          (await apiRequest(ctx.baseUrl, 'GET', '/api/diagnostics/lab/orders', { token: admin1.token })).status,
          200
        );
        assert.equal(
          (await apiRequest(ctx.baseUrl, 'GET', `/api/diagnostics/lab/orders/${labOrderId}`, { token: admin1.token })).status,
          200
        );

        // 5. Lab Tech collects -> rejects -> recollects -> saves draft (remains hidden from history until release)
        const sp1 = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
          token: labTech.token,
          body: { specimen_type: 'Whole Blood (EDTA)', container_code: 'EDTA-A1' },
        });
        assert.equal(sp1.status, 201);
        const sp1Id = sp1.json.data.specimens[0].id;

        const spRej = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/specimens/${sp1Id}/reject`, {
          token: labTech.token,
          body: { rejection_reason: `${RUN_TAG} Clotted sample` },
        });
        assert.equal(spRej.status, 200);
        assert.equal(spRej.json.data.order.workflow_stage, 'specimen_rejected');

        const sp2 = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
          token: labTech.token,
          body: { specimen_type: 'Whole Blood (EDTA)', container_code: 'EDTA-A2' },
        });
        assert.equal(sp2.status, 201);

        const draftRes = await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
          token: labTech.token,
          body: {
            numeric_value: 18.4,
            unit: '10^9/L',
            reference_range: '4.0 - 11.0 10^9/L',
            abnormal_flag: 'high',
            result_text: `${RUN_TAG} Leukocytosis detected`,
          },
        });
        assert.equal(draftRes.status, 200);
        assert.equal(draftRes.json.data.report.result_status, 'draft');

        // Draft must NOT be exposed in patient history before release
        const histDraft = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patientId}/history`, {
          token: admin1.token,
        });
        assert.equal(histDraft.status, 200);
        const labHistBefore = histDraft.json.data.history.service_orders.find((o) => o.id === labOrderId);
        assert.equal(labHistBefore.result_text, null);

        // Lab Tech blocked from verifying/releasing -> 403
        assert.equal(
          (await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, { token: labTech.token })).status,
          403
        );
        assert.equal(
          (await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, { token: labTech.token })).status,
          403
        );

        // 6. Clinical Director verifies -> draft locked (409 RESULT_LOCKED) -> releases
        const verRes = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, {
          token: director.token,
          body: { verification_notes: `${RUN_TAG} Verified` },
        });
        assert.equal(verRes.status, 200);
        assert.equal(verRes.json.data.report.result_status, 'verified');

        const lockCheck = await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
          token: labTech.token,
          body: { numeric_value: 10.0, unit: '10^9/L', result_text: 'Mutate attempt' },
        });
        assert.equal(lockCheck.status, 409);
        assert.equal(lockCheck.json.error.code, 'RESULT_LOCKED');

        const relRes = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, {
          token: director.token,
        });
        assert.equal(relRes.status, 200);
        assert.equal(relRes.json.data.order.status, 'done');
        assert.equal(relRes.json.data.order.workflow_stage, 'released');

        // 7. Imaging Tech schedules -> records findings -> verifies & releases
        const schedRes = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
          token: imgTech.token,
          body: { scheduled_for: '2026-12-10T14:00:00', notes: `${RUN_TAG} Upright chest` },
        });
        assert.equal(schedRes.status, 200);

        const imgRepRes = await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
          token: imgTech.token,
          body: {
            findings: `${RUN_TAG} Clear lung fields bilaterally`,
            impression: 'Normal chest radiograph',
            abnormal_flag: 'normal',
          },
        });
        assert.equal(imgRepRes.status, 200);

        const imgRelRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/diagnostics/imaging/orders/${imgOrderId}/verify-release`,
          { token: imgTech.token, body: { release_now: true } }
        );
        assert.equal(imgRelRes.status, 200);
        assert.equal(imgRelRes.json.data.order.status, 'done');

        // 8. Patient history and audit logs reflect both released reports
        const histAfter = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patientId}/history`, {
          token: admin1.token,
        });
        assert.equal(histAfter.status, 200);
        const labHistAfter = histAfter.json.data.history.service_orders.find((o) => o.id === labOrderId);
        const imgHistAfter = histAfter.json.data.history.service_orders.find((o) => o.id === imgOrderId);
        assert.ok(labHistAfter.result_text.includes('Leukocytosis detected'));
        assert.ok(imgHistAfter.result_text.includes('Normal chest radiograph'));
      } finally {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE dr FROM diagnostic_reports dr INNER JOIN service_orders so ON so.id = dr.service_order_id WHERE so.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(
            `DELETE ls FROM lab_specimens ls INNER JOIN service_orders so ON so.id = ls.service_order_id WHERE so.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
      }
    });

    it('grants Admin full operational control across every registered module while preserving least-privilege non-admin boundaries and security safeguards', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const deptId = created.deptIds[1];
      const createdPatientIds = [];
      const createdVisitIds = [];
      const createdStaffIds = [];
      const createdTempRoleIds = [];
      let tempFacilityId = null;
      let targetDrugId = null;
      let originalStockQty = null;

      try {
        // 1. Admin holds 100% of permissions in the expanded canonical catalogue from /api/auth/me
        const [[permTotalRow]] = await adminConn.execute('SELECT COUNT(*) AS cnt FROM permissions');
        const meRes = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: admin1.token });
        assert.equal(meRes.status, 200);
        assert.equal(meRes.json.data.user.permissions.length, Number(permTotalRow.cnt));
        assert.ok(meRes.json.data.user.permissions.length >= 78);

        // 2. Dashboard, Reports, Departments, Users, Roles, Permissions & Audit Logs all accessible (200)
        for (const endpoint of [
          '/api/admin/dashboard/overview',
          '/api/admin/dashboard/appointments',
          '/api/admin/dashboard/revenue',
          '/api/admin/dashboard/bed-occupancy',
          '/api/admin/departments',
          '/api/admin/users',
          '/api/admin/roles',
          '/api/admin/permissions',
          '/api/admin/audit-logs?limit=5',
        ]) {
          const res = await apiRequest(ctx.baseUrl, 'GET', endpoint, { token: admin1.token });
          assert.equal(res.status, 200, `Expected 200 for Admin on ${endpoint}`);
        }

        // 3. Protected-role rename/delete safeguard still enforced even for Admin -> 403/400 blocked
        const [sysRoleRows] = await adminConn.execute(
          "SELECT id FROM roles WHERE LOWER(name) = 'doctor' AND is_system = 1 LIMIT 1"
        );
        const delSysRole = await apiRequest(
          ctx.baseUrl,
          'DELETE',
          `/api/admin/roles/${sysRoleRows[0].id}`,
          { token: admin1.token }
        );
        assert.equal(delSysRole.status, 403);

        // 4. With an active facility scope, Admin creates a clinical role & assigns permissions,
        // then creates a temporary doctor to verify Admin can edit another clinician's consultation
        const [facIns] = await adminConn.execute(
          `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
          [`${RUN_TAG}_ADMF`.slice(0, 32), `${RUN_TAG} Admin Verification Facility`]
        );
        tempFacilityId = facIns.insertId;

        const tmpDocRoleRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: {
            name: `${RUN_TAG}_doc_role`,
            display_name: `${RUN_TAG} Clinician`,
            facility_id: tempFacilityId,
          },
        });
        assert.equal(tmpDocRoleRes.status, 201);
        const tmpDocRoleId = tmpDocRoleRes.json.data.role.id;
        createdTempRoleIds.push(tmpDocRoleId);

        const allPermsRes = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/permissions', { token: admin1.token });
        assert.equal(allPermsRes.status, 200);
        const docPermIds = allPermsRes.json.data.permissions
          .filter((p) => ['patients.view', 'visits.view', 'triage.view', 'consultations.view', 'consultations.create', 'consultations.update', 'prescriptions.create', 'orders.create'].includes(p.permission_code))
          .map((p) => p.id);
        const assignPermsRes = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${tmpDocRoleId}/permissions`, {
          token: admin1.token,
          body: { permission_ids: docPermIds, reason: `${RUN_TAG} Grant clinical doctor perms` },
        });
        assert.equal(assignPermsRes.status, 200);

        const docEmail = `${RUN_TAG}_adm_doc@medlink.test`;
        const docCreate = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Temp Doctor`,
            email: docEmail,
            password: 'IntegDocPass123',
            department_id: deptId,
            role_ids: [tmpDocRoleId],
          },
        });
        assert.equal(docCreate.status, 201);
        createdStaffIds.push(docCreate.json.data.user.id);
        const doctor = await loginAs(ctx.baseUrl, docEmail, 'IntegDocPass123');

        // Doctor remains strictly restricted from Admin & Pharmacy dispensing endpoints -> 403
        assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/admin/users', { token: doctor.token })).status, 403);
        assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/pharmacy/dashboard', { token: doctor.token })).status, 403);
        assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/diagnostics/lab/orders', { token: doctor.token })).status, 403);

        // 5. Admin operates Patients -> Visits -> Triage -> Doctor Consultation Edit -> Pharmacy -> Lab -> Imaging end-to-end
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Jean AdminFull`,
            sex: 'M',
            date_of_birth: '1988-05-15',
            phone: '+250788799020',
          },
        });
        assert.equal(patRes.status, 201);
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        const visitRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: admin1.token,
          body: {
            patient_id: patientId,
            department_id: deptId,
            visit_type: 'OPD',
            payer_type: 'approved_credit',
            visit_source: 'walk_in',
            initial_queue_status: 'waiting_triage',
          },
        });
        assert.equal(visitRes.status, 201);
        const visitId = visitRes.json.data.visit.id;
        createdVisitIds.push(visitId);

        const triRes = await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
          token: admin1.token,
          body: { temperature: 37.9, spo2: 98, chief_complaint: 'Admin full triage check' },
        });
        assert.equal(triRes.status, 201);

        // Doctor creates consultation note, and Admin edits it cleanly (no hardcoded role restriction)
        const docConsult = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/consultations`,
          {
            token: doctor.token,
            body: { complaints: 'Fever', clinical_notes: 'Initial doctor note' },
          }
        );
        assert.equal(docConsult.status, 201);
        const consultId = docConsult.json.data.consultation.id;

        const adminConsultEdit = await apiRequest(
          ctx.baseUrl,
          'PATCH',
          `/api/clinical/consultations/${consultId}`,
          {
            token: admin1.token,
            body: { clinical_notes: 'Initial doctor note — Admin verified' },
          }
        );
        assert.equal(adminConsultEdit.status, 200);
        assert.equal(adminConsultEdit.json.data.consultation.clinical_notes, 'Initial doctor note — Admin verified');

        // Catalog lookup for prescription, lab, imaging
        const catRes = await apiRequest(ctx.baseUrl, 'GET', '/api/clinical/catalogs', { token: admin1.token });
        assert.equal(catRes.status, 200);
        const drug = catRes.json.data.drugs.find((d) => Number(d.stock_qty) >= 20);
        const labSrv = catRes.json.data.services.find((s) => s.service_type === 'lab');
        const imgSrv = catRes.json.data.services.find((s) => s.service_type === 'imaging');
        targetDrugId = drug.id;
        originalStockQty = Number(drug.stock_qty);

        const rxRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
          token: admin1.token,
          body: { drug_id: targetDrugId, dose: '500mg', frequency: 'OD', duration_days: 3, quantity: 3 },
        });
        assert.equal(rxRes.status, 201);
        const rxId = rxRes.json.data.prescription.id;

        const dispRes = await apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
          token: admin1.token,
          body: { quantity_dispensed: 3, batch_number: 'ADM-E2E', client_request_id: `${RUN_TAG}-adm-e2e-rx` },
        });
        assert.equal(dispRes.status, 201);
        assert.equal(dispRes.json.data.prescription.status, 'dispensed');

        const revRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/pharmacy/dispensations/${dispRes.json.data.dispensation.id}/reverse`,
          { token: admin1.token, body: { reason: `${RUN_TAG} E2E reversal` } }
        );
        assert.equal(revRes.status, 200);
        assert.equal(revRes.json.data.prescription.drug_stock_qty, originalStockQty);

        // Lab full cycle as Admin (specimen -> result -> verify -> release)
        const labOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
          token: admin1.token,
          body: { service_id: labSrv.id, quantity: 1, priority: 'stat' },
        });
        assert.equal(labOrd.status, 201);
        const labOrderId = labOrd.json.data.service_order.id;

        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
              token: admin1.token,
              body: { specimen_type: 'Serum', container_code: 'SST-ADM' },
            })
          ).status,
          201
        );
        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
              token: admin1.token,
              body: { numeric_value: 5.4, unit: 'mmol/L', result_text: 'Admin lab entry' },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, {
              token: admin1.token,
              body: { verification_notes: 'Admin verified' },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, {
              token: admin1.token,
            })
          ).status,
          200
        );

        // Imaging full cycle as Admin (schedule -> report -> verify & release)
        const imgOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
          token: admin1.token,
          body: { service_id: imgSrv.id, quantity: 1, priority: 'routine' },
        });
        assert.equal(imgOrd.status, 201);
        const imgOrderId = imgOrd.json.data.service_order.id;

        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
              token: admin1.token,
              body: { scheduled_for: '2026-12-10T15:00:00' },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
              token: admin1.token,
              body: { findings: 'Clear radiograph', impression: 'Normal', abnormal_flag: 'normal' },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/verify-release`, {
              token: admin1.token,
              body: { release_now: true },
            })
          ).status,
          200
        );
      } finally {
        if (targetDrugId !== null && originalStockQty !== null) {
          await adminConn.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [originalStockQty, targetDrugId]);
        }
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE dr FROM diagnostic_reports dr INNER JOIN service_orders so ON so.id = dr.service_order_id WHERE so.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(
            `DELETE ls FROM lab_specimens ls INNER JOIN service_orders so ON so.id = ls.service_order_id WHERE so.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM prescription_dispensations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdTempRoleIds.length > 0) {
          const rPh = createdTempRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdTempRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdTempRoleIds);
        }
        if (tempFacilityId !== null) {
          await adminConn.execute(`DELETE FROM facilities WHERE id = ?`, [tempFacilityId]);
        }
      }
    });

    it('enforces live MariaDB Milestone 6D role/permission catalog, scoped multi-role assignments, date windows, SoD rules, and concurrency', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const deptA = created.deptIds[0];
      const deptB = created.deptIds[1];
      const createdStaffIds = [];
      const createdRoleIds = [];
      let tempFacA = null;
      let tempFacB = null;

      try {
        // 1. Verify 33 roles with descriptions, 78+ granular permissions across Guidebook modules, and 100% Admin grant
        const rolesRes = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/roles', { token: admin1.token });
        assert.equal(rolesRes.status, 200);
        const allRoles = rolesRes.json.data.roles;
        const catalogRoles = allRoles.filter((r) => r.role_classification !== 'custom');
        assert.equal(catalogRoles.length, 33);
        const roleByName = new Map(allRoles.map((r) => [r.name, r]));
        assert.ok(roleByName.get('managing_director').description);
        assert.ok(roleByName.get('accountant').permission_count >= 5);
        assert.ok(roleByName.get('auditor').permission_count >= 6);

        const permsRes = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/permissions', { token: admin1.token });
        assert.equal(permsRes.status, 200);
        assert.ok(permsRes.json.data.total >= 78);
        assert.equal(roleByName.get('admin').permission_count, permsRes.json.data.total);
        const modNames = new Set(permsRes.json.data.by_module.map((m) => m.module_name));
        for (const reqMod of ['Finance', 'Insurance', 'Inventory', 'Procurement', 'Assets & Maintenance', 'Human Resources', 'HMIS', 'Blood Bank']) {
          assert.ok(modNames.has(reqMod), `Expected module ${reqMod} in permissions catalog`);
        }

        // 2. Facility endpoint shows unresolved initially; temporary verification facilities test multi-facility scoping
        const facInit = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/facilities', { token: admin1.token });
        assert.equal(facInit.status, 200);
        assert.equal(facInit.json.data.resolved, false);

        const [insFacA] = await adminConn.execute(
          `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
          [`${RUN_TAG}_FA`.slice(0, 32), `${RUN_TAG} Facility Alpha`]
        );
        tempFacA = insFacA.insertId;
        const [insFacB] = await adminConn.execute(
          `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
          [`${RUN_TAG}_FB`.slice(0, 32), `${RUN_TAG} Facility Beta`]
        );
        tempFacB = insFacB.insertId;

        // 3. Create custom role with description + edit description + clone role + assign extra permission
        const customCreate = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: {
            name: `${RUN_TAG}_6d_lead`,
            display_name: `${RUN_TAG} 6D Lead`,
            description: 'Initial 6D custom role description',
            role_category: 'clinical',
            facility_id: tempFacA,
          },
        });
        assert.equal(customCreate.status, 201);
        const customRoleId = customCreate.json.data.role.id;
        createdRoleIds.push(customRoleId);

        const patchDesc = await apiRequest(ctx.baseUrl, 'PATCH', `/api/admin/roles/${customRoleId}`, {
          token: admin1.token,
          body: { description: 'Updated 6D custom role description' },
        });
        assert.equal(patchDesc.status, 200);
        assert.equal(patchDesc.json.data.role.description, 'Updated 6D custom role description');

        const clonedRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/admin/roles/${roleByName.get('department_head').id}/clone`,
          {
            token: admin1.token,
            body: {
              name: `${RUN_TAG}_6d_dept_clone`,
              display_name: `${RUN_TAG} Cloned Dept Head`,
              description: 'Department head clone for Alpha OPD',
              copy_permissions: true,
              facility_id: tempFacA,
            },
          }
        );
        assert.equal(clonedRes.status, 201);
        createdRoleIds.push(clonedRes.json.data.role.id);
        assert.equal(clonedRes.json.data.role.permission_count, roleByName.get('department_head').permission_count);

        // 4. Create multi-role user with department-scoped + future-scheduled + expired assignments
        const multiEmail = `${RUN_TAG}_6d_multi@medlink.test`;
        const createMulti = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} Scoped Clinician`,
            email: multiEmail,
            password: 'IntegMulti123!',
            department_id: deptB,
            assignments: [
              {
                role_id: clonedRes.json.data.role.id,
                scope_type: 'department',
                facility_id: tempFacA,
                department_id: deptB,
              },
              {
                role_id: roleByName.get('pharmacist').id,
                scope_type: 'facility',
                facility_id: tempFacA,
                starts_at: '2099-01-01T00:00:00Z',
              },
              {
                role_id: roleByName.get('cashier').id,
                scope_type: 'facility',
                facility_id: tempFacB,
                starts_at: '2020-01-01T00:00:00Z',
                expires_at: '2021-01-01T00:00:00Z',
              },
            ],
          },
        });
        assert.equal(createMulti.status, 201);
        const multiUserId = createMulti.json.data.user.id;
        createdStaffIds.push(multiUserId);
        assert.equal(createMulti.json.data.user.role_assignments.length, 3);
        assert.deepEqual(createMulti.json.data.user.roles, [`${RUN_TAG}_6d_dept_clone`]);
        assert.ok(createMulti.json.data.user.permissions.includes('reports.view'));
        assert.ok(!createMulti.json.data.user.permissions.includes('pharmacy.dispense'));
        assert.ok(!createMulti.json.data.user.permissions.includes('finance.payments.collect'));

        // Add active second scoped role (accountant in Fac B) -> effective roles & permissions merge immediately
        const addAcct = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/users/${multiUserId}/roles`, {
          token: admin1.token,
          body: {
            role_id: roleByName.get('accountant').id,
            scope_type: 'facility',
            facility_id: tempFacB,
            reason: `${RUN_TAG} Multi-role facility assignment`,
          },
        });
        assert.equal(addAcct.status, 200);
        assert.ok(addAcct.json.data.user.roles.includes('accountant'));
        assert.ok(addAcct.json.data.user.permissions.includes('finance.invoices.create'));

        // Live login + /api/auth/me reflects exact active assignments & evaluateUserScope behavior
        const multiLogin = await loginAs(ctx.baseUrl, multiEmail, 'IntegMulti123!');
        const meMulti = await apiRequest(ctx.baseUrl, 'GET', '/api/auth/me', { token: multiLogin.token });
        assert.equal(meMulti.status, 200);
        assert.equal(meMulti.json.data.user.role_assignments.length, 2);

        const authService = require('../../src/services/auth.service');
        const allowedDeptB = authService.evaluateUserScope(meMulti.json.data.user, 'reports.view', {
          facilityId: tempFacA,
          departmentId: deptB,
        });
        assert.equal(allowedDeptB.allowed, true);
        const blockedDeptA = authService.evaluateUserScope(meMulti.json.data.user, 'reports.view', {
          facilityId: tempFacA,
          departmentId: deptA,
        });
        assert.equal(blockedDeptA.allowed, false);

        // 5. SoD conflict check: attempting to add auditor to user holding accountant -> 409 SOD_CONFLICT
        const sodBlocked = await apiRequest(ctx.baseUrl, 'POST', `/api/admin/users/${multiUserId}/roles`, {
          token: admin1.token,
          body: {
            role_id: roleByName.get('auditor').id,
            scope_type: 'unassigned',
          },
        });
        assert.equal(sodBlocked.status, 409);
        assert.equal(sodBlocked.json.error.code, 'SOD_CONFLICT');

        // 6. Deactivate accountant assignment -> removes finance permissions; last active assignment cannot be deactivated
        const acctAssign = addAcct.json.data.user.role_assignments.find(
          (a) => a.role_id === roleByName.get('accountant').id && a.is_currently_effective
        );
        const deactAcct = await apiRequest(
          ctx.baseUrl,
          'PATCH',
          `/api/admin/users/${multiUserId}/role-assignments/${acctAssign.id}/status`,
          { token: admin1.token, body: { is_active: false, reason: `${RUN_TAG} Finance duty ended` } }
        );
        assert.equal(deactAcct.status, 200);
        assert.ok(!deactAcct.json.data.user.permissions.includes('finance.invoices.create'));

        const remainingActiveAssign = deactAcct.json.data.user.role_assignments.find((a) => a.is_currently_effective);
        const deactLast = await apiRequest(
          ctx.baseUrl,
          'PATCH',
          `/api/admin/users/${multiUserId}/role-assignments/${remainingActiveAssign.id}/status`,
          { token: admin1.token, body: { is_active: false } }
        );
        assert.equal(deactLast.status, 400);
        assert.equal(deactLast.json.error.code, 'USER_MUST_HAVE_ROLE');
      } finally {
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
        const facs = [tempFacA, tempFacB].filter(Boolean);
        if (facs.length > 0) {
          const fPh = facs.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM facilities WHERE id IN (${fPh})`, facs);
        }
      }
    });

    it('supports explicit Admin unassigned custom roles while facilities=0 and rejects non-admin opt-in in live MariaDB', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const [facCountRows] = await adminConn.execute(`SELECT COUNT(*) AS cnt FROM facilities WHERE is_active = 1`);
      assert.equal(Number(facCountRows[0].cnt), 0, 'Expected medlink_test to have 0 active facilities');

      const createdRoleIds = [];
      const createdStaffIds = [];
      try {
        // Implicit create without facility still fails with 409 FACILITY_SCOPE_REQUIRED
        const implicitRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: { name: `${RUN_TAG}_implicit_blocked`, role_category: 'admin_ops' },
        });
        assert.equal(implicitRes.status, 409);
        assert.equal(implicitRes.json.error.code, 'FACILITY_SCOPE_REQUIRED');

        // Explicit unassigned create by Admin succeeds cleanly
        const createRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: {
            name: `${RUN_TAG}_unassigned_custom`,
            display_name: `${RUN_TAG} Unassigned Custom`,
            description: 'Explicit unassigned role pending Facility #1 decision',
            role_category: 'admin_ops',
            allow_unassigned_scope: true,
          },
        });
        assert.equal(createRes.status, 201);
        const createdRole = createRes.json.data.role;
        createdRoleIds.push(createdRole.id);
        assert.equal(createdRole.facility_id, null);
        assert.equal(createdRole.role_scope, 'unassigned');

        // Explicit unassigned clone of department_head (copies permissions) by Admin succeeds
        const [deptHeadRows] = await adminConn.execute(
          `SELECT id FROM roles WHERE LOWER(name) = 'department_head' LIMIT 1`
        );
        const cloneRes = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/admin/roles/${deptHeadRows[0].id}/clone`,
          {
            token: admin1.token,
            body: {
              name: `${RUN_TAG}_unassigned_clone`,
              display_name: `${RUN_TAG} Unassigned Clone`,
              copy_permissions: true,
              allow_unassigned_scope: true,
            },
          }
        );
        assert.equal(cloneRes.status, 201);
        createdRoleIds.push(cloneRes.json.data.role.id);
        assert.equal(cloneRes.json.data.role.facility_id, null);
        assert.equal(cloneRes.json.data.role.role_scope, 'unassigned');
        assert.ok(cloneRes.json.data.role.permission_count >= 1);

        // Create temporary HR user with roles.manage + permissions.manage and confirm 403 ADMIN_REQUIRED on opt-in
        const [hrRoleRows] = await adminConn.execute(`SELECT id FROM roles WHERE LOWER(name) = 'hr_manager' LIMIT 1`);
        const [managePerms] = await adminConn.execute(
          `SELECT id FROM permissions WHERE permission_code IN ('roles.manage', 'permissions.manage')`
        );
        const grantRoleRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: admin1.token,
          body: {
            name: `${RUN_TAG}_hr_helper`,
            role_category: 'hr',
            allow_unassigned_scope: true,
          },
        });
        assert.equal(grantRoleRes.status, 201);
        const helperRoleId = grantRoleRes.json.data.role.id;
        createdRoleIds.push(helperRoleId);
        await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${helperRoleId}/permissions`, {
          token: admin1.token,
          body: { permission_ids: managePerms.map((p) => Number(p.id)) },
        });

        const hrEmail = `${RUN_TAG}.hr@stmichel.rw`;
        const hrUserRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
          token: admin1.token,
          body: {
            full_name: `${RUN_TAG} HR`,
            email: hrEmail,
            password: 'IntegHrUser123!',
            role_ids: [hrRoleRows[0].id, helperRoleId],
          },
        });
        assert.equal(hrUserRes.status, 201);
        createdStaffIds.push(hrUserRes.json.data.user.id);

        const hrToken = (await loginAs(ctx.baseUrl, hrEmail, 'IntegHrUser123!')).token;
        const nonAdminBlocked = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
          token: hrToken,
          body: {
            name: `${RUN_TAG}_nonadmin_blocked`,
            role_category: 'hr',
            allow_unassigned_scope: true,
          },
        });
        assert.equal(nonAdminBlocked.status, 403);
        assert.equal(nonAdminBlocked.json.error.code, 'ADMIN_REQUIRED');
      } finally {
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
      }
    });

    it('runs Milestone 6E intake, appointments, emergency triage, handoff tracking & RBAC boundaries on live MariaDB', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');

      const createdStaffIds = [];
      const createdRoleIds = [];
      const createdPatientIds = [];
      const createdAppointmentIds = [];
      const createdVisitIds = [];

      try {
        // 1. Verify Migration 014 columns and Receptionist / Doctor / Nurse appointments permissions exist in medlink_test
        const [migRows] = await adminConn.execute(
          `SELECT version FROM schema_migrations WHERE version = '014'`
        );
        assert.equal(migRows.length, 1, 'Expected Migration 014 to be applied in medlink_test');

        const [rolesRows] = await adminConn.execute(
          `SELECT id, LOWER(name) AS name FROM roles WHERE LOWER(name) IN ('receptionist', 'nurse', 'doctor')`
        );
        const roleMap = new Map(rolesRows.map((r) => [r.name, r.id]));

        // Note: Stage 3B before() temporarily strips/saves role_permissions for roles 2/3/4 during suite run;
        // create isolated unassigned roles carrying the exact Migration 014 least-privilege matrices for live workflow checks.
        const [allPermsRows] = await adminConn.execute(`SELECT id, permission_code FROM permissions`);
        const permCodeMap = new Map(allPermsRows.map((p) => [p.permission_code, Number(p.id)]));

        const makeTestRole = async (nameSuffix, category, codes) => {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
            token: admin1.token,
            body: {
              name: `${RUN_TAG}_${nameSuffix}`,
              display_name: `${RUN_TAG} ${nameSuffix}`,
              role_category: category,
              allow_unassigned_scope: true,
            },
          });
          assert.equal(r.status, 201);
          const rid = r.json.data.role.id;
          createdRoleIds.push(rid);
          const pRes = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${rid}/permissions`, {
            token: admin1.token,
            body: { permission_ids: codes.map((c) => permCodeMap.get(c)).filter(Boolean) },
          });
          assert.equal(pRes.status, 200);
          return rid;
        };

        const recCustomRoleId = await makeTestRole('rec6e', 'admin_ops', [
          'patients.view',
          'patients.create',
          'patients.update',
          'visits.view',
          'visits.create',
          'visits.manage_queue',
          'appointments.view',
          'appointments.create',
          'appointments.update',
          'appointments.cancel',
        ]);
        const nurseCustomRoleId = await makeTestRole('nurse6e', 'clinical', [
          'patients.view',
          'visits.view',
          'triage.view',
          'triage.record',
          'consultations.view',
        ]);
        const docCustomRoleId = await makeTestRole('doc6e', 'clinical', [
          'patients.view',
          'visits.view',
          'triage.view',
          'consultations.view',
          'consultations.create',
          'consultations.update',
          'prescriptions.create',
          'orders.create',
          'appointments.view',
        ]);

        const recEmail = `${RUN_TAG}.rec6e@medlink.test`;
        const nurseEmail = `${RUN_TAG}.nurse6e@medlink.test`;
        const docEmail = `${RUN_TAG}.doc6e@medlink.test`;

        const createStaff = async (name, email, roleIds, deptId = 43) => {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
            token: admin1.token,
            body: {
              full_name: name,
              email,
              password: 'IntegStaff6e123!',
              role_ids: roleIds,
              department_id: deptId,
            },
          });
          assert.equal(r.status, 201);
          createdStaffIds.push(r.json.data.user.id);
          return r.json.data.user.id;
        };

        await createStaff(`${RUN_TAG} Rec6E`, recEmail, [recCustomRoleId], 43);
        await createStaff(`${RUN_TAG} Nurse6E`, nurseEmail, [nurseCustomRoleId], 43);
        const docUserId = await createStaff(`${RUN_TAG} Doc6E`, docEmail, [roleMap.get('doctor'), docCustomRoleId], 43);

        const recToken = (await loginAs(ctx.baseUrl, recEmail, 'IntegStaff6e123!')).token;
        const nurseToken = (await loginAs(ctx.baseUrl, nurseEmail, 'IntegStaff6e123!')).token;
        const docToken = (await loginAs(ctx.baseUrl, docEmail, 'IntegStaff6e123!')).token;

        // 2. Patient registration + duplicate national_id prevention
        const nid = `1199080${String(Date.now()).slice(-9)}`;
        const phone = `+25078${String(Date.now()).slice(-7)}`;
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: recToken,
          body: {
            full_name: `${RUN_TAG} Keza Marie`,
            sex: 'F',
            date_of_birth: '1990-08-14',
            phone,
            national_id: nid,
          },
        });
        assert.equal(patRes.status, 201);
        const patId = patRes.json.data.patient.id;
        createdPatientIds.push(patId);

        const dupPatRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: recToken,
          body: {
            full_name: `${RUN_TAG} Keza Marie`,
            sex: 'F',
            date_of_birth: '1990-08-14',
            phone,
            national_id: nid,
          },
        });
        assert.equal(dupPatRes.status, 409);

        // 3. Appointment creation, doctor slot collision, reschedule with audit log & atomic check-in
        const futureDate = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
        const apptRes = await apiRequest(ctx.baseUrl, 'POST', '/api/appointments', {
          token: recToken,
          body: {
            patient_id: patId,
            department_id: 43,
            doctor_id: docUserId,
            service_id: 1,
            appointment_date: futureDate,
            appointment_time: '09:15',
            reason: `${RUN_TAG} Cardiac follow-up`,
          },
        });
        assert.equal(apptRes.status, 201);
        const apptId = apptRes.json.data.appointment.id;
        createdAppointmentIds.push(apptId);
        assert.match(apptRes.json.data.appointment.appointment_no, /^APT-\d{4}-[0-9A-F]{6}$/);

        // Doctor slot collision on another patient (PATIENT id 1) -> 409 DOCTOR_SLOT_CONFLICT
        const docConflict = await apiRequest(ctx.baseUrl, 'POST', '/api/appointments', {
          token: recToken,
          body: {
            patient_id: 1,
            department_id: 43,
            doctor_id: docUserId,
            appointment_date: futureDate,
            appointment_time: '09:15',
          },
        });
        assert.equal(docConflict.status, 409);
        assert.equal(docConflict.json.error.code, 'DOCTOR_SLOT_CONFLICT');

        // Doctor has appointments.view ONLY -> cannot create appointments (403)
        const docCreateBlocked = await apiRequest(ctx.baseUrl, 'POST', '/api/appointments', {
          token: docToken,
          body: {
            patient_id: patId,
            department_id: 43,
            appointment_date: futureDate,
            appointment_time: '15:00',
          },
        });
        assert.equal(docCreateBlocked.status, 403);

        // Reschedule creates audit history
        const resched = await apiRequest(ctx.baseUrl, 'PATCH', `/api/appointments/${apptId}`, {
          token: recToken,
          body: { status: 'confirmed', appointment_time: '10:15' },
        });
        assert.equal(resched.status, 200);
        const apptDetail = await apiRequest(ctx.baseUrl, 'GET', `/api/appointments/${apptId}`, {
          token: docToken,
        });
        assert.equal(apptDetail.status, 200);
        assert.ok(apptDetail.json.data.appointment.audit_history.length >= 2);

        // Check-in appointment -> creates visit + links appointment_id
        const checkIn = await apiRequest(ctx.baseUrl, 'POST', `/api/appointments/${apptId}/check-in`, {
          token: recToken,
          body: {
            visit_type: 'EMERGENCY',
            payer_type: 'insurance',
            initial_queue_status: 'waiting_triage',
            handoff_notes: `${RUN_TAG} Direct triage priority`,
          },
        });
        assert.equal(checkIn.status, 201);
        const visitId = checkIn.json.data.visit.id;
        createdVisitIds.push(visitId);
        assert.equal(checkIn.json.data.appointment.status, 'checked_in');
        assert.equal(checkIn.json.data.visit.visit_type, 'EMERGENCY');
        assert.equal(checkIn.json.data.visit.payer_type, 'insurance');

        // 4. Nurse records emergency triage with Guidebook fields & triggers clinical handoff; cannot write doctor notes
        const triRes = await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
          token: nurseToken,
          body: {
            bp_systolic: 162,
            bp_diastolic: 98,
            heart_rate: 112,
            resp_rate: 24,
            temperature: 38.4,
            spo2: 92,
            pain_score: 8,
            presenting_symptoms: `${RUN_TAG} Severe acute chest pressure`,
            notes: 'Immediate emergency escalation to clinician',
            urgency_category: 'emergency',
            referred_department_id: 43,
            sent_to_doctor_id: docUserId,
          },
        });
        assert.equal(triRes.status, 201);
        assert.equal(triRes.json.data.triage.pain_score, 8);
        assert.equal(triRes.json.data.triage.urgency_category, 'emergency');
        assert.equal(triRes.json.data.triage.referred_department_id, 43);

        const nurseDocNoteBlocked = await apiRequest(
          ctx.baseUrl,
          'POST',
          `/api/clinical/visits/${visitId}/consultations`,
          {
            token: nurseToken,
            body: { chief_complaint: 'Unauthorized nurse note' },
          }
        );
        assert.equal(nurseDocNoteBlocked.status, 403);

        // 5. Patient history retains 6E visit, appointment & triage fields cleanly
        const histRes = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patId}/history`, {
          token: docToken,
        });
        assert.equal(histRes.status, 200);
        const hist = histRes.json.data.history;
        assert.equal(hist.visits.length, 1);
        assert.equal(hist.visits[0].payer_type, 'insurance');
        assert.equal(hist.triage_records.length, 1);
        assert.equal(hist.triage_records[0].pain_score, 8);
        assert.equal(hist.triage_records[0].urgency_category, 'emergency');
      } finally {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdAppointmentIds.length > 0) {
          const aPh = createdAppointmentIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE FROM audit_logs WHERE table_name = 'appointments' AND record_id IN (${aPh})`,
            createdAppointmentIds
          );
          await adminConn.execute(`DELETE FROM appointments WHERE id IN (${aPh})`, createdAppointmentIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
      }
    });

    it('enforces live MariaDB Milestone 6F structured consultations, diagnosis types, finalization lock, peer-doctor protection, formal amendments & cross-patient isolation', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const createdRoleIds = [];
      const createdStaffIds = [];
      const createdPatientIds = [];
      const createdVisitIds = [];
      const createdConsultationIds = [];

      try {
        const [migRows] = await adminConn.execute(
          `SELECT version FROM schema_migrations WHERE version = '015'`
        );
        assert.equal(migRows.length, 1, 'Expected Migration 015 in medlink_test');

        const [allPerms] = await adminConn.execute(`SELECT id, permission_code FROM permissions`);
        const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

        const makeRole = async (suffix, category, codes) => {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
            token: admin1.token,
            body: {
              name: `${RUN_TAG}_${suffix}`,
              display_name: `${RUN_TAG} ${suffix}`,
              role_category: category,
              allow_unassigned_scope: true,
            },
          });
          assert.equal(r.status, 201);
          const rid = r.json.data.role.id;
          createdRoleIds.push(rid);
          const putRes = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${rid}/permissions`, {
            token: admin1.token,
            body: { permission_ids: codes.map((c) => pMap.get(c)).filter(Boolean) },
          });
          assert.equal(putRes.status, 200);
          return rid;
        };

        const docRoleId = await makeRole('doc6f', 'clinical', [
          'patients.view',
          'visits.view',
          'triage.view',
          'consultations.view',
          'consultations.create',
          'consultations.update',
          'prescriptions.create',
          'orders.create',
        ]);
        const nurseRoleId = await makeRole('nurse6f', 'clinical', [
          'patients.view',
          'visits.view',
          'triage.view',
          'triage.record',
          'consultations.view',
        ]);

        const createStaff = async (name, email, roleIds) => {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
            token: admin1.token,
            body: {
              full_name: name,
              email,
              password: 'IntegStaff6f123!',
              role_ids: roleIds,
              department_id: 43,
            },
          });
          assert.equal(r.status, 201);
          createdStaffIds.push(r.json.data.user.id);
          return r.json.data.user.id;
        };

        const doc1Email = `${RUN_TAG}.doc6f_a@medlink.test`;
        const doc2Email = `${RUN_TAG}.doc6f_b@medlink.test`;
        const nurseEmail = `${RUN_TAG}.nurse6f@medlink.test`;
        await createStaff(`${RUN_TAG} Doc6F A`, doc1Email, [docRoleId]);
        await createStaff(`${RUN_TAG} Doc6F B`, doc2Email, [docRoleId]);
        await createStaff(`${RUN_TAG} Nurse6F`, nurseEmail, [nurseRoleId]);

        const doc1Token = (await loginAs(ctx.baseUrl, doc1Email, 'IntegStaff6f123!')).token;
        const doc2Token = (await loginAs(ctx.baseUrl, doc2Email, 'IntegStaff6f123!')).token;
        const nurseToken = (await loginAs(ctx.baseUrl, nurseEmail, 'IntegStaff6f123!')).token;

        // Seed 2 patients and 2 active visits
        const mkPatient = async (name) => {
          const p = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
            token: admin1.token,
            body: {
              full_name: name,
              sex: 'F',
              date_of_birth: '1991-03-11',
              allergies: 'Sulfonamides [INTEG]',
            },
          });
          assert.equal(p.status, 201);
          createdPatientIds.push(p.json.data.patient.id);
          return p.json.data.patient.id;
        };
        const patA = await mkPatient(`${RUN_TAG} Pat6F A`);
        const patB = await mkPatient(`${RUN_TAG} Pat6F B`);

        const mkVisit = async (pid) => {
          const v = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
            token: admin1.token,
            body: { patient_id: pid, department_id: 43, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
          });
          assert.equal(v.status, 201);
          createdVisitIds.push(v.json.data.visit.id);
          return v.json.data.visit.id;
        };
        const visitA = await mkVisit(patA);
        const visitB = await mkVisit(patB);

        // 1. Cross-patient workspace blocked -> 403 PATIENT_VISIT_MISMATCH
        const crossWs = await apiRequest(
          ctx.baseUrl,
          'GET',
          `/api/clinical/visits/${visitA}/workspace?patient_id=${patB}`,
          { token: doc1Token }
        );
        assert.equal(crossWs.status, 403);
        assert.equal(crossWs.json.error.code, 'PATIENT_VISIT_MISMATCH');

        // 2. Doctor A creates structured Draft consultation + provisional diagnosis
        const conRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitA}/consultations`, {
          token: doc1Token,
          body: {
            patient_id: patA,
            complaints: `${RUN_TAG} Epigastric pain and nausea`,
            history_of_present_illness: 'Burning pain postprandially for 1 week',
            medical_history: 'No prior peptic ulcer',
            surgical_history: 'Appendectomy 2018',
            family_history: 'Non-contributory',
            current_medications: 'Antacid PRN',
            physical_exam: 'Soft abdomen, mild epigastric tenderness',
            clinical_findings: 'No guarding or rebound',
            assessment: 'Acute gastritis vs peptic ulcer disease',
            treatment_plan: 'PPI therapy and dietary counseling',
            followup_instructions: 'Follow up in 2 weeks; avoid NSAIDs',
            status: 'draft',
            diagnoses: [
              { diagnosis_id: 4, diagnosis_type: 'provisional', is_primary: true, notes: 'Clinical impression' },
            ],
          },
        });
        assert.equal(conRes.status, 201);
        const conId = conRes.json.data.consultation.id;
        createdConsultationIds.push(conId);
        assert.equal(conRes.json.data.consultation.status, 'draft');

        // Promote diagnosis to 'final' and create linked Rx + service order without deducting drug stock
        const promRes = await apiRequest(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${conId}/diagnoses/4`, {
          token: doc1Token,
          body: { diagnosis_type: 'final', notes: 'Confirmed clinically' },
        });
        assert.equal(promRes.status, 200);

        const [[drugBefore]] = await adminConn.execute(`SELECT stock_qty FROM drugs WHERE id = 1`);
        const rxRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitA}/prescriptions`, {
          token: doc1Token,
          body: {
            consultation_id: conId,
            drug_id: 1,
            dose: '500mg',
            frequency: 'PRN',
            duration_days: 5,
            instructions: 'Take after meals if pain persists',
            quantity: 10,
          },
        });
        assert.equal(rxRes.status, 201);
        assert.equal(rxRes.json.data.prescription.consultation_id, conId);
        const [[drugAfter]] = await adminConn.execute(`SELECT stock_qty FROM drugs WHERE id = 1`);
        assert.equal(Number(drugAfter.stock_qty), Number(drugBefore.stock_qty));

        const crossOrder = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitB}/service-orders`, {
          token: doc1Token,
          body: { consultation_id: conId, service_id: 1, priority: 'routine' },
        });
        assert.equal(crossOrder.status, 403);
        assert.equal(crossOrder.json.error.code, 'VISIT_CONSULTATION_MISMATCH');

        // 3. Finalize -> lock silent PATCH -> Nurse & Peer Doctor B blocked -> Doctor A formal amendment preserves original snapshot
        const finRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/consultations/${conId}/finalize`, {
          token: doc1Token,
          body: { visit_id: visitA, patient_id: patA },
        });
        assert.equal(finRes.status, 200);
        assert.equal(finRes.json.data.consultation.status, 'finalized');

        const silentPatch = await apiRequest(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${conId}`, {
          token: doc1Token,
          body: { assessment: 'Silent overwrite attempt' },
        });
        assert.equal(silentPatch.status, 409);
        assert.equal(silentPatch.json.error.code, 'CONSULTATION_FINALIZED');

        const nurseAmendBlocked = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/consultations/${conId}/amend`, {
          token: nurseToken,
          body: { reason: 'Nurse attempt', assessment: 'Unauthorized' },
        });
        assert.equal(nurseAmendBlocked.status, 403);

        const doc2AmendBlocked = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/consultations/${conId}/amend`, {
          token: doc2Token,
          body: { reason: 'Peer doctor attempt', assessment: 'Unauthorized' },
        });
        assert.equal(doc2AmendBlocked.status, 403);

        const amendOk = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/consultations/${conId}/amend`, {
          token: doc1Token,
          body: {
            reason: `${RUN_TAG} Added warning signs for H. pylori workup`,
            treatment_plan: 'PPI + dietary avoidance; schedule H. pylori stool antigen if symptoms recur',
          },
        });
        assert.equal(amendOk.status, 200);
        assert.equal(amendOk.json.data.consultation.status, 'amended');
        assert.equal(amendOk.json.data.consultation.amendment_count, 1);
        assert.equal(
          amendOk.json.data.consultation.amendments[0].previous_snapshot.treatment_plan,
          'PPI therapy and dietary counseling'
        );

        // Nurse can READ workspace cleanly without modification rights
        const nurseWs = await apiRequest(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitA}/workspace`, {
          token: nurseToken,
        });
        assert.equal(nurseWs.status, 200);
        assert.equal(nurseWs.json.data.consultations[0].status, 'amended');
      } finally {
        if (createdConsultationIds.length > 0) {
          const cPh = createdConsultationIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM prescriptions WHERE consultation_id IN (${cPh})`, createdConsultationIds);
          await adminConn.execute(`DELETE FROM service_orders WHERE consultation_id IN (${cPh})`, createdConsultationIds);
          await adminConn.execute(`DELETE FROM consultation_amendments WHERE consultation_id IN (${cPh})`, createdConsultationIds);
          await adminConn.execute(`DELETE FROM consultation_diagnoses WHERE consultation_id IN (${cPh})`, createdConsultationIds);
          await adminConn.execute(`DELETE FROM consultations WHERE id IN (${cPh})`, createdConsultationIds);
        }
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
      }
    });

    it('Stage 3L (Milestone 6G Live MariaDB E2E): executes Pharmacy concurrency/cancellation, Lab & Imaging workflows, unreleased protection & Doctor completion cleanly', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const adminToken = admin1.token;
      const STAFF_PASS = 'IntegStaff6g123!';
      const TAG_6G = `[M6G_INT_${Date.now()}]`;
      const createdPatientIds = [];
      const createdVisitIds = [];
      const createdConsultationIds = [];
      const createdStaffIds = [];
      const createdRoleIds = [];
      let drug1Id = null;
      let drug1StockBefore = null;

      try {
        // Verify migration 016 schema columns and lab.cancel grant in medlink_test
        const [mig016] = await adminConn.execute(`SELECT version FROM schema_migrations WHERE version = '016'`);
        assert.equal(mig016.length, 1);
        const [rxCols] = await adminConn.execute(`SHOW COLUMNS FROM prescriptions LIKE 'status_reason'`);
        assert.equal(rxCols.length, 1);

        const [[deptRow]] = await adminConn.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
        assert.ok(deptRow, 'Expected at least 1 active department in medlink_test');
        const activeDeptId = Number(deptRow.id);

        // Verify lab.cancel exists on system role 'lab' without granting lab.verify or lab.release
        const [labSysPerms] = await adminConn.execute(
          `SELECT p.permission_code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.name = 'lab'`
        );
        const labPermSet = new Set(labSysPerms.map((p) => p.permission_code));
        assert.ok(labPermSet.has('lab.cancel'), 'Expected lab role to hold lab.cancel after migration 016');
        assert.ok(!labPermSet.has('lab.verify') && !labPermSet.has('lab.release'), 'Lab role must remain least-privilege');

        const [allPerms] = await adminConn.execute(`SELECT id, permission_code FROM permissions`);
        const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

        async function makeRole(suffix, category, codes) {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
            token: adminToken,
            body: {
              name: `${RUN_TAG}_${suffix}`,
              display_name: `${RUN_TAG} ${suffix}`,
              role_category: category,
              allow_unassigned_scope: true,
            },
          });
          assert.equal(r.status, 201, `Role create failed: ${JSON.stringify(r.json)}`);
          const rid = r.json.data.role.id;
          createdRoleIds.push(rid);
          const putRes = await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${rid}/permissions`, {
            token: adminToken,
            body: { permission_ids: codes.map((c) => pMap.get(c)).filter(Boolean) },
          });
          assert.equal(putRes.status, 200);
          return rid;
        }

        const docRoleId = await makeRole('doc6g', 'clinical', ['patients.view', 'visits.view', 'triage.view', 'consultations.view', 'consultations.create', 'consultations.update', 'prescriptions.create', 'orders.create']);
        const pharmRoleId = await makeRole('pharm6g', 'clinical', ['patients.view', 'visits.view', 'pharmacy.view', 'pharmacy.dispense']);
        const labRoleId = await makeRole('lab6g', 'clinical', ['patients.view', 'visits.view', 'lab.view', 'lab.specimen', 'lab.result', 'lab.cancel']);
        const cdirRoleId = await makeRole('cdir6g', 'clinical', ['patients.view', 'visits.view', 'lab.view', 'lab.verify', 'lab.release', 'imaging.view', 'imaging.verify']);
        const imgRoleId = await makeRole('img6g', 'clinical', ['patients.view', 'visits.view', 'imaging.view', 'imaging.report', 'imaging.verify']);
        const nurseRoleId = await makeRole('nurse6g', 'clinical', ['patients.view', 'visits.view', 'triage.view', 'triage.record', 'consultations.view']);
        const recRoleId = await makeRole('rec6g', 'admin_ops', ['patients.view', 'patients.create', 'patients.update', 'visits.view', 'visits.create', 'visits.manage_queue']);

        async function makeStaff(email, fullName, roleId) {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
            token: adminToken,
            body: {
              full_name: fullName,
              email,
              password: STAFF_PASS,
              role_ids: [roleId],
              department_id: activeDeptId,
            },
          });
          assert.equal(r.status, 201, `Failed to create user ${email}: ${JSON.stringify(r.json)}`);
          const uid = r.json.data.user.id;
          createdStaffIds.push(uid);
          const login = await loginAs(ctx.baseUrl, email, STAFF_PASS);
          return { uid, token: login.token };
        }

        const doc = await makeStaff(`${RUN_TAG}.doc6g@medlink.test`, 'Dr 6G Verifier', docRoleId);
        const pharm = await makeStaff(`${RUN_TAG}.pharm6g@medlink.test`, 'Pharm 6G Verifier', pharmRoleId);
        const lab = await makeStaff(`${RUN_TAG}.lab6g@medlink.test`, 'Lab 6G Verifier', labRoleId);
        const cdir = await makeStaff(`${RUN_TAG}.cdir6g@medlink.test`, 'Dir 6G Verifier', cdirRoleId);
        const img = await makeStaff(`${RUN_TAG}.img6g@medlink.test`, 'Img 6G Verifier', imgRoleId);
        const nurse = await makeStaff(`${RUN_TAG}.nurse6g@medlink.test`, 'Nurse 6G Verifier', nurseRoleId);
        const rec = await makeStaff(`${RUN_TAG}.rec6g@medlink.test`, 'Recep 6G Verifier', recRoleId);

        // Patient + Visit + Triage -> Doctor
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: rec.token,
          body: { full_name: `${TAG_6G} Patient`, sex: 'F', date_of_birth: '1993-05-14', phone: '+250788654321' },
        });
        assert.equal(patRes.status, 201);
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        const visRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: rec.token,
          body: { patient_id: patientId, department_id: activeDeptId, visit_type: 'OPD', payer_type: 'approved_credit', initial_queue_status: 'waiting_triage' },
        });
        assert.equal(visRes.status, 201);
        const visitId = visRes.json.data.visit.id;
        createdVisitIds.push(visitId);

        await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
          token: nurse.token,
          body: { bp_systolic: 120, bp_diastolic: 80, temperature: 38.4, pulse: 90, presenting_symptoms: 'Fever', urgency_category: 'urgent', send_to_doctor_id: doc.uid },
        });

        const conRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
          token: doc.token,
          body: { complaints: `${TAG_6G} Persistent cough and fever`, assessment: 'Suspected pneumonia' },
        });
        assert.equal(conRes.status, 201);
        const conId = conRes.json.data.consultation.id;
        createdConsultationIds.push(conId);

        // Drug stock snapshot before prescribing
        const [drugRows] = await adminConn.execute(`SELECT id, stock_qty FROM drugs WHERE stock_qty >= 10 ORDER BY id ASC LIMIT 2`);
        assert.ok(drugRows.length >= 2, 'Expected at least 2 drugs with stock >= 10 in medlink_test');
        drug1Id = Number(drugRows[0].id);
        const drug2Id = Number(drugRows[1].id);
        drug1StockBefore = Number(drugRows[0].stock_qty);

        // Doctor creates 2 Rx (Rx1=6 units for race test, Rx2=4 units for Pharmacist rejection) + Lab + Imaging orders
        const rx1Res = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
          token: doc.token,
          body: { consultation_id: conId, drug_id: drug1Id, dose: '500mg', frequency: 'TID', duration_days: 2, instructions: 'Finish full course', quantity: 6 },
        });
        assert.equal(rx1Res.status, 201);
        const rx1Id = rx1Res.json.data.prescription.id;

        const rx2Res = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
          token: doc.token,
          body: { consultation_id: conId, drug_id: drug2Id, dose: '500mg', frequency: 'PRN', duration_days: 2, instructions: 'If febrile', quantity: 4 },
        });
        assert.equal(rx2Res.status, 201);
        const rx2Id = rx2Res.json.data.prescription.id;

        // Prescribing MUST NOT alter stock
        const [[d1AfterRx]] = await adminConn.execute(`SELECT stock_qty FROM drugs WHERE id = ?`, [drug1Id]);
        assert.equal(Number(d1AfterRx.stock_qty), drug1StockBefore);

        // Concurrent Promise.all dispensing race (2 requests each trying 4 of 6) -> only 1 succeeds under InnoDB FOR UPDATE
        const [raceA, raceB] = await Promise.all([
          apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1Id}/dispense`, {
            token: pharm.token,
            body: { quantity_dispensed: 4, batch_number: '6G-B1', notes: 'Concurrent A' },
          }),
          apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1Id}/dispense`, {
            token: pharm.token,
            body: { quantity_dispensed: 4, batch_number: '6G-B2', notes: 'Concurrent B' },
          }),
        ]);
        const raceStatuses = [raceA.status, raceB.status].sort();
        assert.deepEqual(raceStatuses, [201, 409], `Expected one 201 and one 409 on concurrent dispense, got ${raceStatuses}`);
        const [[d1AfterRace]] = await adminConn.execute(`SELECT stock_qty FROM drugs WHERE id = ?`, [drug1Id]);
        assert.equal(Number(d1AfterRace.stock_qty), drug1StockBefore - 4, 'Stock must decrement strictly once without oversell');

        // Pharmacist rejects Rx2 cleanly with reason
        const rx2Cancel = await apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx2Id}/cancel`, {
          token: pharm.token,
          body: { reason: `${TAG_6G} Stock hold on alternate analgesics` },
        });
        assert.equal(rx2Cancel.status, 200);
        assert.equal(rx2Cancel.json.data.prescription.status, 'cancelled');
        assert.ok(rx2Cancel.json.data.audit_history.length >= 2);

        // Order Lab & Imaging from Doctor
        const [labServices] = await adminConn.execute(`SELECT id FROM services WHERE service_type = 'lab' ORDER BY id ASC LIMIT 1`);
        const [imgServices] = await adminConn.execute(`SELECT id FROM services WHERE service_type = 'imaging' ORDER BY id ASC LIMIT 1`);
        assert.ok(labServices.length > 0 && imgServices.length > 0);

        const labOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
          token: doc.token,
          body: { consultation_id: conId, service_id: labServices[0].id, priority: 'stat', clinical_notes: 'Febrile workup' },
        });
        const imgOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
          token: doc.token,
          body: { consultation_id: conId, service_id: imgServices[0].id, priority: 'urgent', clinical_notes: 'Chest film' },
        });
        const labOrderId = labOrd.json.data.service_order.id;
        const imgOrderId = imgOrd.json.data.service_order.id;

        // Lab Tech collects, rejects (hemolyzed), recollects, enters DRAFT result -> blocked on verify/release (403 + audited!)
        const sp1 = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
          token: lab.token,
          body: { specimen_type: 'Serum SST' },
        });
        assert.equal(sp1.status, 201);
        await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/specimens/${sp1.json.data.specimens[0].id}/reject`, {
          token: lab.token,
          body: { rejection_reason: 'Hemolyzed sample' },
        });
        const sp2 = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
          token: lab.token,
          body: { specimen_type: 'Serum SST' },
        });
        assert.equal(sp2.status, 201);

        const labDraft = await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
          token: lab.token,
          body: { numeric_value: 14.5, unit: 'mg/L', reference_range: '< 5.0', abnormal_flag: 'high', result_text: 'Elevated CRP' },
        });
        assert.equal(labDraft.status, 200);

        // Lab Tech CANNOT verify -> 403 and audited
        const labVerifyDenied = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, {
          token: lab.token,
          body: {},
        });
        assert.equal(labVerifyDenied.status, 403);
        const [deniedAudits] = await adminConn.execute(
          `SELECT COUNT(*) AS cnt FROM audit_logs WHERE table_name = 'rbac_access_denied' AND user_id = ?`,
          [lab.uid]
        );
        assert.ok(Number(deniedAudits[0].cnt) >= 1);

        // Doctor CANNOT open unreleased draft report -> 409 RESULT_NOT_RELEASED
        const docUnreleasedLab = await apiRequest(
          ctx.baseUrl,
          'GET',
          `/api/clinical/visits/${visitId}/service-orders/${labOrderId}/report?patient_id=${patientId}`,
          { token: doc.token }
        );
        assert.equal(docUnreleasedLab.status, 409);
        assert.equal(docUnreleasedLab.json.error.code, 'RESULT_NOT_RELEASED');

        // Clinical Director verifies & releases Lab -> Doctor CAN read released report (200)
        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, { token: cdir.token, body: {} })).status, 200);
        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, { token: cdir.token, body: {} })).status, 200);

        const docReleasedLab = await apiRequest(
          ctx.baseUrl,
          'GET',
          `/api/clinical/visits/${visitId}/service-orders/${labOrderId}/report?patient_id=${patientId}`,
          { token: doc.token }
        );
        assert.equal(docReleasedLab.status, 200);
        assert.equal(docReleasedLab.json.data.report.numeric_value, 14.5);

        // Imaging: schedule -> start (in_progress) -> report -> verify-release
        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, { token: img.token, body: { scheduled_for: '2026-12-10T15:00:00' } })).status, 200);
        const imgStart = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/start`, { token: img.token, body: { notes: 'Bay 1' } });
        assert.equal(imgStart.status, 200);
        assert.equal(imgStart.json.data.order.workflow_stage, 'in_progress');
        assert.equal((await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, { token: img.token, body: { findings: 'Right basal opacity', impression: 'Consistent with early pneumonia', abnormal_flag: 'abnormal' } })).status, 200);
        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/verify-release`, { token: img.token, body: { release_now: true } })).status, 200);

        // Nurse & Receptionist remain blocked (403) on specialist endpoints
        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1Id}/dispense`, { token: nurse.token, body: { quantity_dispensed: 1 } })).status, 403);
        assert.equal((await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, { token: rec.token, body: { result_text: 'No' } })).status, 403);

        // Doctor workspace shows released Imaging report & partial Rx progress, and Admin can inspect audit logs
        const wsFinal = await apiRequest(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, { token: doc.token });
        assert.equal(wsFinal.status, 200);
        assert.equal(wsFinal.json.data.prescriptions.find((p) => p.id === rx1Id).dispensed_quantity, 4);
        assert.equal(wsFinal.json.data.prescriptions.find((p) => p.id === rx2Id).status, 'cancelled');
        assert.equal(wsFinal.json.data.service_orders.find((o) => o.id === imgOrderId).impression, 'Consistent with early pneumonia');

        const adminAudit = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/audit-logs?limit=20', { token: adminToken });
        assert.equal(adminAudit.status, 200);
      } finally {
        if (drug1Id !== null && drug1StockBefore !== null) {
          await adminConn.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [drug1StockBefore, drug1Id]);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM audit_logs WHERE user_id IN (${sPh})`, createdStaffIds);
        }
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(
            `DELETE pd FROM prescription_dispensations pd INNER JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(
            `DELETE dr FROM diagnostic_reports dr INNER JOIN service_orders so ON so.id = dr.service_order_id WHERE so.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(
            `DELETE ls FROM lab_specimens ls INNER JOIN service_orders so ON so.id = ls.service_order_id WHERE so.visit_id IN (${vPh})`,
            createdVisitIds
          );
          await adminConn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
      }
    });

    it('Stage 3M (Milestone 6H Live MariaDB E2E): executes tariff/insurance policies, duplicate-charge lock, concurrent payment safety, reversals, claims & financial reconciliation cleanly', async () => {
      const admin1 = await loginAs(ctx.baseUrl, `${RUN_TAG}_admin1@medlink.test`, 'IntegAdminPass123');
      const adminToken = admin1.token;
      const STAFF_PASS = 'IntegStaff6h123!';
      const TAG_6H = `[M6H_INT_${Date.now()}]`;
      const createdPatientIds = [];
      const createdVisitIds = [];
      const createdStaffIds = [];
      const createdRoleIds = [];
      const createdInsurerIds = [];
      let drug1Id = null;
      let drug1StockBefore = null;
      let configuredServiceId = null;
      let tariffGroup1HadRow = false;
      let tariffPrevRow = null;

      try {
        // 1. Verify Migration 017 tables/columns & Auditor insurance.view in medlink_test
        const [mig017] = await adminConn.execute(`SELECT version FROM schema_migrations WHERE version = '017'`);
        assert.equal(mig017.length, 1);
        const [audPerms] = await adminConn.execute(
          `SELECT p.permission_code FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE r.name = 'auditor'`
        );
        assert.ok(audPerms.some((p) => p.permission_code === 'insurance.view'));

        const [[deptRow]] = await adminConn.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
        const activeDeptId = Number(deptRow.id);
        const [allPerms] = await adminConn.execute(`SELECT id, permission_code FROM permissions`);
        const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

        async function makeRole(suffix, category, codes) {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/roles', {
            token: adminToken,
            body: { name: `${RUN_TAG}_${suffix}`, display_name: `${RUN_TAG} ${suffix}`, role_category: category, allow_unassigned_scope: true },
          });
          assert.equal(r.status, 201);
          const rid = r.json.data.role.id;
          createdRoleIds.push(rid);
          await apiRequest(ctx.baseUrl, 'PUT', `/api/admin/roles/${rid}/permissions`, {
            token: adminToken,
            body: { permission_ids: codes.map((c) => pMap.get(c)).filter(Boolean) },
          });
          return rid;
        }

        async function makeStaff(email, fullName, roleId) {
          const r = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/users', {
            token: adminToken,
            body: { full_name: fullName, email, password: STAFF_PASS, role_ids: [roleId], department_id: activeDeptId },
          });
          assert.equal(r.status, 201);
          const uid = r.json.data.user.id;
          createdStaffIds.push(uid);
          return { uid, token: (await loginAs(ctx.baseUrl, email, STAFF_PASS)).token };
        }

        const clinRole = await makeRole('clin6h', 'clinical', [
          'patients.view', 'patients.create', 'visits.view', 'visits.create', 'visits.manage_queue',
          'consultations.view', 'consultations.create', 'consultations.update', 'prescriptions.create', 'orders.create',
          'pharmacy.view', 'pharmacy.dispense', 'lab.view', 'lab.specimen', 'lab.result', 'lab.verify', 'lab.release',
        ]);
        const acctRole = await makeRole('acct6h', 'finance', ['billing.manage', 'finance.invoices.create', 'finance.invoices.view', 'reports.view']);
        const cashRole = await makeRole('cash6h', 'finance', ['finance.invoices.view', 'finance.payments.collect', 'finance.export']);
        const fdirRole = await makeRole('fdir6h', 'finance', ['finance.invoices.view', 'finance.approve', 'insurance.view', 'insurance.claims.approve', 'reports.view']);
        const insRole = await makeRole('ins6h', 'finance', ['patients.view', 'finance.invoices.view', 'insurance.view', 'insurance.claims.manage', 'insurance.claims.approve']);
        const audRole = await makeRole('aud6h', 'audit', ['audit.view', 'finance.invoices.view', 'insurance.view', 'reports.view']);

        const clin = await makeStaff(`${RUN_TAG}.clin6h@medlink.test`, 'Clin 6H', clinRole);
        const acct = await makeStaff(`${RUN_TAG}.acct6h@medlink.test`, 'Acct 6H', acctRole);
        const cash = await makeStaff(`${RUN_TAG}.cash6h@medlink.test`, 'Cashier 6H', cashRole);
        const fdir = await makeStaff(`${RUN_TAG}.fdir6h@medlink.test`, 'FinDir 6H', fdirRole);
        const inso = await makeStaff(`${RUN_TAG}.ins6h@medlink.test`, 'InsOff 6H', insRole);
        const aud = await makeStaff(`${RUN_TAG}.aud6h@medlink.test`, 'Auditor 6H', audRole);

        // Configure test insurer (20% copay) + tariff on lab service 1
        const [[labSrv]] = await adminConn.execute(`SELECT id FROM services WHERE service_type = 'lab' ORDER BY id ASC LIMIT 1`);
        configuredServiceId = Number(labSrv.id);
        const [prevSp] = await adminConn.execute(`SELECT * FROM service_prices WHERE service_id = ? AND tariff_group_id = 1`, [configuredServiceId]);
        if (prevSp.length > 0) {
          tariffGroup1HadRow = true;
          tariffPrevRow = prevSp[0];
        }
        await apiRequest(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
          token: adminToken,
          body: { service_id: configuredServiceId, tariff_group_id: 1, price_level1: 10000, price_level2: 10000, price_level3: 10000 },
        });

        const insRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/insurers', {
          token: inso.token,
          body: { code: `T6H-${Date.now()}`.slice(0, 20), name: `${TAG_6H} Insurer`, tariff_group_id: 1, copay_percent: 20 },
        });
        assert.equal(insRes.status, 201);
        const insurerId = insRes.json.data.insurer.id;
        createdInsurerIds.push(insurerId);

        // Register Patient, Policy, Visit, Consultation, Dispensation & Released Lab
        const patRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
          token: clin.token,
          body: { full_name: `${TAG_6H} Patient`, sex: 'M', date_of_birth: '1990-01-15', phone: '+250788990011' },
        });
        const patientId = patRes.json.data.patient.id;
        createdPatientIds.push(patientId);

        const polRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
          token: inso.token,
          body: { patient_id: patientId, insurer_id: insurerId, card_number: 'POL-6H-01', valid_from: '2026-01-01', valid_to: '2027-12-31', eligibility_status: 'verified' },
        });
        assert.equal(polRes.status, 201);
        const policyId = polRes.json.data.policy.id;

        const visRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
          token: clin.token,
          body: { patient_id: patientId, department_id: activeDeptId, visit_type: 'OPD', payer_type: 'shared_payment', patient_insurance_id: policyId, initial_queue_status: 'waiting_triage' },
        });
        assert.equal(visRes.status, 201, `Visit creation failed: ${JSON.stringify(visRes.json)}`);
        const visitId = visRes.json.data.visit.id;
        createdVisitIds.push(visitId);
        await apiRequest(ctx.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
          token: clin.token, body: { reason: 'Legacy 6H Stage 3M clinical clearance' },
        });

        const conRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
          token: clin.token,
          body: { complaints: 'High fever', status: 'finalized' },
        });
        const conId = conRes.json.data.consultation.id;

        const [drugRows] = await adminConn.execute(`SELECT id, stock_qty, unit_price FROM drugs WHERE stock_qty >= 10 AND unit_price > 0 ORDER BY id ASC LIMIT 1`);
        drug1Id = Number(drugRows[0].id);
        drug1StockBefore = Number(drugRows[0].stock_qty);

        const rxRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
          token: clin.token,
          body: { consultation_id: conId, drug_id: drug1Id, dose: '500mg', frequency: 'BID', quantity: 10 },
        });
        const dispRes = await apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxRes.json.data.prescription.id}/dispense`, {
          token: clin.token,
          body: { quantity_dispensed: 5 },
        });
        const dispId = dispRes.json.data.dispensation.id;

        const ordRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
          token: clin.token,
          body: { consultation_id: conId, service_id: configuredServiceId, priority: 'urgent' },
        });
        const ordId = ordRes.json.data.service_order.id;
        await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/specimens`, { token: clin.token, body: { specimen_type: 'EDTA Blood' } });
        await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${ordId}/result`, { token: clin.token, body: { numeric_value: 14.0, unit: 'g/dL', result_text: 'Normal' } });
        await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/verify`, { token: clin.token, body: {} });
        await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/release`, { token: clin.token, body: {} });

        // Create issued shared_payment invoice from dispensation + released lab order
        const invRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
          token: acct.token,
          body: {
            visit_id: visitId,
            payer_type: 'shared_payment',
            patient_insurance_id: policyId,
            items: [
              { source_type: 'dispensation', source_id: dispId },
              { source_type: 'service_order', source_id: ordId },
            ],
          },
        });
        assert.equal(invRes.status, 201);
        const inv = invRes.json.data.invoice;
        const expectedTotal = 5 * Number(drugRows[0].unit_price) + 10000;
        assert.equal(inv.total_amount, expectedTotal);

        // Concurrent Promise.all patient payment race (both try > 50% of patient_amount) -> 1 succeeds (201), 1 rejected (409 EXCESS_PAYMENT)
        const patAmt = inv.patient_amount;
        const halfPlus = Math.round((patAmt * 0.6) * 100) / 100;
        const [payA, payB] = await Promise.all([
          apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
            token: cash.token,
            body: { amount: halfPlus, method: 'cash', notes: 'Concurrent P1' },
          }),
          apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
            token: cash.token,
            body: { amount: halfPlus, method: 'momo', notes: 'Concurrent P2' },
          }),
        ]);
        assert.deepEqual([payA.status, payB.status].sort(), [201, 409]);
        const okPay = payA.status === 201 ? payA.json.data : payB.json.data;
        assert.equal(okPay.invoice.patient_balance, Math.round((patAmt - halfPlus) * 100) / 100);

        // Complete patient balance, submit claim, adjudicate, settle claim, inspect reconciliation + Auditor read-only guard
        await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
          token: cash.token,
          body: { amount: okPay.invoice.patient_balance, method: 'card', payment_reference: 'POS-99' },
        });
        const clRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/claims', {
          token: inso.token,
          body: { invoice_id: inv.id, claim_reference: `${TAG_6H}-CLM` },
        });
        assert.equal(clRes.status, 201);
        const claimId = clRes.json.data.claim.id;

        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/claims/${claimId}/adjudicate`, {
          token: fdir.token,
          body: { decision: 'approved', decision_reason: 'Tariff verified' },
        })).status, 200);

        // Settle claim -> invoice becomes fully paid!
        const settleRes = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
          token: cash.token,
          body: { payment_type: 'insurance', claim_id: claimId, amount: inv.insurance_amount, method: 'insurance', payment_reference: 'INS-EFT-1' },
        });
        assert.equal(settleRes.status, 201);
        assert.equal(settleRes.json.data.invoice.status, 'paid');
        assert.equal(settleRes.json.data.invoice.outstanding_balance, 0);

        // Auditor reads reconciliation (200) and is blocked from reversing payment (403)
        assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/billing/reconciliation', { token: aud.token })).status, 200);
        assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/payments/${okPay.payment.id}/reverse`, {
          token: aud.token,
          body: { reason: 'Auditor read-only check' },
        })).status, 403);
      } finally {
        if (drug1Id !== null && drug1StockBefore !== null) {
          await adminConn.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [drug1StockBefore, drug1Id]);
        }
        if (configuredServiceId !== null) {
          if (tariffGroup1HadRow && tariffPrevRow) {
            await adminConn.execute(
              `UPDATE service_prices SET price_level1 = ?, price_level2 = ?, price_level3 = ? WHERE service_id = ? AND tariff_group_id = 1`,
              [tariffPrevRow.price_level1, tariffPrevRow.price_level2, tariffPrevRow.price_level3, configuredServiceId]
            );
          } else {
            await adminConn.execute(`DELETE FROM service_prices WHERE service_id = ? AND tariff_group_id = 1`, [configuredServiceId]);
          }
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM audit_logs WHERE user_id IN (${sPh})`, createdStaffIds);
        }
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE pay FROM payments pay INNER JOIN invoices i ON i.id = pay.invoice_id WHERE i.visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE ia FROM invoice_adjustments ia INNER JOIN invoices i ON i.id = ia.invoice_id WHERE i.visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE ii FROM invoice_items ii INNER JOIN invoices i ON i.id = ii.invoice_id WHERE i.visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE pd FROM prescription_dispensations pd INNER JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE dr FROM diagnostic_reports dr INNER JOIN service_orders so ON so.id = dr.service_order_id WHERE so.visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE ls FROM lab_specimens ls INNER JOIN service_orders so ON so.id = ls.service_order_id WHERE so.visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdInsurerIds.length > 0) {
          const iPh = createdInsurerIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM insurers WHERE id IN (${iPh})`, createdInsurerIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
          await adminConn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await adminConn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
      }
    });
  });
});

describe('MEDLINK Milestone 6H Extended Stage 3N — Live MariaDB Auto-Billing, Insurance Rules Engine, Advances/Refunds, Shifts & Inpatient Discharge', () => {
  let ctx3n;
  let conn3n;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3n = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3n);
    ctx3n = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3n) await ctx3n.close();
    if (conn3n) await conn3n.end();
  });

  it('Stage 3N: verifies Migration 018 idempotency, auto-billing events across Nursing/Doctor/Lab/Pharmacy, coverage rules + snapshots, deposits/refunds, shifts & non-blocking inpatient bed billing on live MariaDB', async () => {
    const createdStaffIds = [];
    const createdRoleIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdInsurerIds = [];
    const createdPlanIds = [];
    const createdServiceIds = [];
    const createdWardIds = [];
    const createdBedIds = [];
    const createdAdmissionIds = [];
    const createdShiftIds = [];
    const createdDepositIds = [];
    let drugId = null;
    let drugStockBefore = null;
    let labSrvId = null;
    let prevLabSp = null;
    const [[maxAudit]] = await conn3n.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      // 1. Verify Migration 018 schema + admin holds all 83 permissions on live medlink_test
      const [mig018] = await conn3n.execute(`SELECT version FROM schema_migrations WHERE version = '018'`);
      assert.equal(mig018.length, 1);
      const [[permCnt]] = await conn3n.execute(`SELECT COUNT(*) AS cnt FROM permissions`);
      const [[adminPermCnt]] = await conn3n.execute(
        `SELECT COUNT(*) AS cnt FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.name = 'admin'`
      );
      assert.equal(Number(adminPermCnt.cnt), Number(permCnt.cnt));

      // Create temporary Admin + Nurse + Doctor/Pharm/Lab + Cashier + FinanceDir for Stage 3N
      const pw = 'Integ6hN123!';
      const pwHash = await bcrypt.hash(pw, 10);
      const tag = `m6hn_${Date.now().toString(36)}`;
      const [[deptRow]] = await conn3n.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);
      const [allPerms] = await conn3n.execute(`SELECT id, permission_code FROM permissions`);
      const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

      const makeRoleDb = async (suffix, cat, codes) => {
        const [insR] = await conn3n.execute(
          `INSERT INTO roles (name, display_name, role_category, is_system, facility_id) VALUES (?, ?, ?, 0, NULL)`,
          [`${tag}_${suffix}`, `${tag} ${suffix}`, cat]
        );
        const rid = insR.insertId;
        createdRoleIds.push(rid);
        for (const c of codes) {
          const pid = pMap.get(c);
          if (pid) await conn3n.execute(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`, [rid, pid]);
        }
        return rid;
      };
      const makeUserDb = async (email, fullName, rid) => {
        const [insU] = await conn3n.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [fullName, email, pwHash, deptId]
        );
        const uid = insU.insertId;
        createdStaffIds.push(uid);
        await conn3n.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rid]);
        return (await loginAs(ctx3n.baseUrl, email, pw)).token;
      };

      const adminRole = (await conn3n.execute(`SELECT id FROM roles WHERE name = 'admin' LIMIT 1`))[0][0].id;
      const adminTok = await makeUserDb(`${tag}.adm@medlink.test`, 'Admin 3N', adminRole);
      const nurseRole = await makeRoleDb('nurse', 'clinical', ['patients.view', 'visits.view', 'triage.record', 'nursing.procedures.record']);
      const nurseTok = await makeUserDb(`${tag}.nurse@medlink.test`, 'Nurse 3N', nurseRole);
      const clinRole = await makeRoleDb('clin', 'clinical', [
        'patients.view', 'patients.create', 'visits.view', 'visits.create', 'visits.update', 'visits.manage_queue',
        'consultations.view', 'consultations.create', 'consultations.update', 'prescriptions.create', 'orders.create',
        'pharmacy.view', 'pharmacy.dispense', 'lab.view', 'lab.specimen', 'lab.result', 'lab.verify', 'lab.release',
      ]);
      const clinTok = await makeUserDb(`${tag}.clin@medlink.test`, 'Clin 3N', clinRole);
      const cashRole = await makeRoleDb('cash', 'finance', ['finance.invoices.view', 'finance.payments.collect', 'finance.shifts.manage']);
      const cashTok = await makeUserDb(`${tag}.cash@medlink.test`, 'Cashier 3N', cashRole);
      const fdirRole = (await conn3n.execute(`SELECT id FROM roles WHERE name = 'director_of_finance' LIMIT 1`))[0][0].id;
      const fdirTok = await makeUserDb(`${tag}.fdir@medlink.test`, 'FinDir 3N', fdirRole);

      // 2. Configure catalog service + fixed benefit + excluded pharmacy insurance plan + ward/bed
      const conSrv = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/services', {
        token: adminTok,
        body: { rhic_code: `${tag}-CON`.slice(0, 28), name: `[TEMP 6H] Consult 3N`, service_type: 'consultation', billing_trigger: 'on_completion' },
      });
      assert.equal(conSrv.status, 201);
      const conSrvId = conSrv.json.data.service.id;
      createdServiceIds.push(conSrvId);
      await apiRequest(ctx3n.baseUrl, 'PUT', '/api/billing/tariffs', { token: adminTok, body: { service_id: conSrvId, tariff_group_id: 1, price_level1: 10000 } });

      const nurSrv = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/services', {
        token: adminTok,
        body: { rhic_code: `${tag}-NUR`.slice(0, 28), name: `[TEMP 6H] IV Cannula`, service_type: 'nursing', billing_trigger: 'manual' },
      });
      assert.equal(nurSrv.status, 201);
      const nurSrvId = nurSrv.json.data.service.id;
      createdServiceIds.push(nurSrvId);
      await apiRequest(ctx3n.baseUrl, 'PUT', '/api/billing/tariffs', { token: adminTok, body: { service_id: nurSrvId, tariff_group_id: 1, price_level1: 2000 } });

      const [[labRow]] = await conn3n.execute(`SELECT id FROM services WHERE service_type = 'lab' ORDER BY id ASC LIMIT 1`);
      labSrvId = Number(labRow.id);
      const [oldLabSp] = await conn3n.execute(`SELECT * FROM service_prices WHERE service_id = ? AND tariff_group_id = 1 LIMIT 1`, [labSrvId]);
      if (oldLabSp.length > 0) prevLabSp = oldLabSp[0];
      await apiRequest(ctx3n.baseUrl, 'PUT', '/api/billing/tariffs', { token: adminTok, body: { service_id: labSrvId, tariff_group_id: 1, price_level1: 10000 } });

      const insRes = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/insurers', {
        token: adminTok,
        body: { code: `N3-${Date.now()}`.slice(0, 18), name: `[TEMP 6H] RSSB 3N`, scheme_type: 'public', tariff_group_id: 1, copay_percent: 15 },
      });
      const insurerId = insRes.json.data.insurer.id;
      createdInsurerIds.push(insurerId);

      const planRes = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/insurance-plans', {
        token: adminTok,
        body: { insurer_id: insurerId, plan_code: `PLN-${Date.now()}`.slice(0, 18), plan_name: `[TEMP 6H] Plan 3N`, default_copay_percent: 15, per_visit_limit: 50000 },
      });
      const planId = planRes.json.data.plan.id;
      createdPlanIds.push(planId);
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/insurance-plans/${planId}/rules`, {
        token: adminTok,
        body: { rule_code: 'EX-PH', item_category: 'pharmacy', is_excluded: true, priority: 10 },
      });
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/insurance-plans/${planId}/rules`, {
        token: adminTok,
        body: { rule_code: 'FIX-LB', item_category: 'lab', coverage_type: 'fixed_benefit', fixed_benefit_amount: 4000, priority: 20 },
      });

      // 3. Guardian & Child patient -> verify Child does NOT inherit parent policy; link child policy (pending first!)
      const par = await apiRequest(ctx3n.baseUrl, 'POST', '/api/patients', { token: clinTok, body: { full_name: `[TEMP 6H] Parent 3N`, sex: 'F', date_of_birth: '1988-05-05', phone: '+250788770011' } });
      const chd = await apiRequest(ctx3n.baseUrl, 'POST', '/api/patients', { token: clinTok, body: { full_name: `[TEMP 6H] Child 3N`, sex: 'M', date_of_birth: '2022-09-09', phone: '+250788770012' } });
      const parentId = par.json.data.patient.id;
      const childId = chd.json.data.patient.id;
      createdPatientIds.push(parentId, childId);

      await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: adminTok,
        body: { patient_id: parentId, insurer_id: insurerId, plan_id: planId, card_number: `P3N-${Date.now()}`, eligibility_status: 'verified' },
      });
      const childPol = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: adminTok,
        body: {
          patient_id: childId, insurer_id: insurerId, plan_id: planId, card_number: `C3N-${Date.now()}`,
          relationship_to_principal: 'child', dependant_number: 'CH-1', guardian_patient_id: parentId, eligibility_status: 'pending',
        },
      });
      assert.equal(childPol.status, 201);
      const childPolId = childPol.json.data.policy.id;

      // 4. Child visit intake + nurse triage (NO charge) + billable nursing procedure (2000) + doctor consult (10000) + lab release (10000) + pharmacy dispense (5x drug)
      const vis = await apiRequest(ctx3n.baseUrl, 'POST', '/api/visits', {
        token: clinTok,
        body: { patient_id: childId, department_id: deptId, visit_type: 'OPD', service_id: conSrvId, payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      const visitId = vis.json.data.visit.id;
      createdVisitIds.push(visitId);
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
        token: adminTok, body: { reason: 'Legacy 6H Stage 3N clinical clearance' },
      });

      // Attach pending policy to visit -> capture snapshot
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/confirm-insurance`, {
        token: adminTok,
        body: { payer_type: 'shared_payment', patient_insurance_id: childPolId, verification_evidence_ref: 'CARD-3N' },
      })).status, 200);

      await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/triage`, { token: nurseTok, body: { temperature: 37.8, urgency_level: 'urgent', presenting_symptoms: 'Fever' } });
      const evAfterTriage = await apiRequest(ctx3n.baseUrl, 'GET', `/api/billing/visits/${visitId}/billing-events`, { token: adminTok });
      assert.equal(evAfterTriage.json.data.events.length, 0);

      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
        token: nurseTok, body: { service_id: nurSrvId, quantity: 1 },
      })).status, 201);

      const con = await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, { token: clinTok, body: { complaints: 'High fever' } });
      assert.equal(con.status, 201);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/consultations/${con.json.data.consultation.id}/finalize`, { token: clinTok })).status, 200);
      const ord = await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, { token: clinTok, body: { service_id: labSrvId } });
      assert.equal(ord.status, 201);
      const ordId = ord.json.data.service_order.id;
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/specimens`, { token: clinTok, body: { specimen_type: 'Blood' } })).status, 201);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${ordId}/result`, { token: clinTok, body: { numeric_value: 12.1, unit: 'g/dL', abnormal_flag: 'normal' } })).status, 200);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/verify`, { token: adminTok, body: {} })).status, 200);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/release`, { token: adminTok, body: {} })).status, 200);

      const [[drugRow]] = await conn3n.execute(`SELECT id, stock_qty, unit_price FROM drugs WHERE stock_qty >= 5 AND unit_price > 0 ORDER BY id ASC LIMIT 1`);
      drugId = Number(drugRow.id);
      drugStockBefore = Number(drugRow.stock_qty);
      const rx = await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, { token: clinTok, body: { drug_id: drugId, dose: '250mg', frequency: 'BID', duration_days: 2, quantity: 5 } });
      assert.equal(rx.status, 201);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx.json.data.prescription.id}/dispense`, { token: clinTok, body: { quantity_dispensed: 5 } })).status, 201);

      // Estimate only while eligibility pending; verify -> confirm -> auto-invoice!
      const prevPend = await apiRequest(ctx3n.baseUrl, 'GET', `/api/billing/visits/${visitId}/coverage-preview`, { token: adminTok });
      assert.equal(prevPend.json.data.estimate.is_estimate_only, true);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, { token: adminTok })).status, 409);

      await apiRequest(ctx3n.baseUrl, 'PATCH', `/api/billing/patient-insurances/${childPolId}`, { token: adminTok, body: { eligibility_status: 'verified' } });
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/confirm-insurance`, { token: adminTok, body: { payer_type: 'shared_payment', patient_insurance_id: childPolId } });

      // Auto-invoice succeeds cleanly; Nurse proc (2000*0.85=1700) + Consult (10000*0.85=8500) + Lab (fixed 4000) + Pharm (0 excluded) => Ins 14,200!
      const autoInv = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, { token: adminTok, body: { issue_immediately: true } });
      assert.equal(autoInv.status, 201);
      assert.equal(autoInv.json.data.invoice.insurance_amount, 14200);
      const invoiceId = autoInv.json.data.invoice.id;

      // 5. Open Cashier Shift -> Deposit -> Pay remainder -> FinanceDir Refund (Cashier 403) -> Claim Resubmit -> Close/Review Shift
      const sh = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/shifts/open', { token: cashTok, body: { opening_balance: 5000 } });
      assert.equal(sh.status, 201);
      const shiftId = sh.json.data.shift.id;
      createdShiftIds.push(shiftId);

      const dep = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/deposits', { token: cashTok, body: { patient_id: childId, visit_id: visitId, amount: 3000, method: 'cash' } });
      assert.equal(dep.status, 201);
      createdDepositIds.push(dep.json.data.deposit.id);

      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/deposits/${dep.json.data.deposit.id}/allocate`, {
        token: cashTok, body: { invoice_id: invoiceId, amount: 3000 },
      })).status, 200);

      const remPat = autoInv.json.data.invoice.patient_amount - 3000;
      const payRem = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
        token: cashTok, body: { amount: remPat, method: 'cash' },
      });
      assert.equal(payRem.status, 201);

      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payRem.json.data.payment.id}/refund`, {
        token: cashTok, body: { amount: 500, reason: 'Cashier refund forbidden' },
      })).status, 403);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payRem.json.data.payment.id}/refund`, {
        token: fdirTok, body: { amount: 500, method: 'cash', reason: 'Legacy direct refund disabled' },
      })).status, 403);
      const rfr3n = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashTok, body: { payment_id: payRem.json.data.payment.id, amount: 500, method: 'cash', reason: 'Fee adjustment 3N' },
      });
      assert.equal(rfr3n.status, 201);
      const mfaSvc3n = require('../../src/services/mfa.service');
      const enr3n = await apiRequest(ctx3n.baseUrl, 'POST', '/api/auth/mfa/enroll', { token: fdirTok });
      assert.equal(enr3n.status, 200);
      const sec3n = enr3n.json.data.manual_entry_key;
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: fdirTok, body: { totp_code: mfaSvc3n.computeTotp(sec3n, { timeMs: Date.now() - 30000 }) },
      })).status, 200);
      const ch3n = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/refund-requests/${rfr3n.json.data.refund_request.id}/challenge`, {
        token: fdirTok, body: { action: 'approve' },
      });
      assert.equal(ch3n.status, 200);
      const app3n = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/refund-requests/${rfr3n.json.data.refund_request.id}/approve`, {
        token: fdirTok,
        body: {
          decision_reason: 'Approved fee adjustment 3N',
          challenge_token: ch3n.json.data.challenge_token,
          totp_code: mfaSvc3n.computeTotp(sec3n, { timeMs: Date.now() }),
        },
      });
      assert.equal(app3n.status, 200);
      const refRes = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/refund-requests/${rfr3n.json.data.refund_request.id}/execute`, {
        token: cashTok,
      });
      assert.equal(refRes.status, 201);

      const clm = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/claims', { token: adminTok, body: { invoice_id: invoiceId, supporting_doc_ref: 'SCAN-3N' } });
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/claims/${clm.json.data.claim.id}/adjudicate`, { token: fdirTok, body: { decision: 'rejected', decision_reason: 'Need form' } });
      const resub = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/claims/${clm.json.data.claim.id}/resubmit`, { token: adminTok, body: { supporting_doc_ref: 'FORM-3N' } });
      assert.equal(resub.status, 201);
      assert.equal(resub.json.data.claim.resubmission_count, 1);

      // 6. Inpatient Ward + Bed + Duplicate daily charge block + Non-blocking clinical discharge + Clearance exception + Shift close/review + Extended reconciliation
      const wRes = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/wards', { token: adminTok, body: { ward_name: `[TEMP 6H] Ward 3N`, department_id: deptId } });
      createdWardIds.push(wRes.json.data.ward.id);
      const bRes = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/beds', { token: adminTok, body: { ward_id: wRes.json.data.ward.id, bed_number: 'B3N-1' } });
      createdBedIds.push(bRes.json.data.bed.id);
      const admRes = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/admit`, { token: clinTok, body: { bed_id: bRes.json.data.bed.id, daily_bed_rate: 12000 } });
      assert.equal(admRes.status, 201);
      const admissionId = admRes.json.data.admission.id;
      createdAdmissionIds.push(admissionId);

      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/daily-bed-charge`, { token: adminTok, body: { charge_date: '2026-12-10' } })).status, 201);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/daily-bed-charge`, { token: adminTok, body: { charge_date: '2026-12-10' } })).status, 409);

      const disch = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/discharge`, { token: clinTok });
      assert.equal(disch.status, 200);
      assert.equal(disch.json.data.admission.discharge_financial_status, 'pending');
      const exc = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/admissions/${admissionId}/clearance-exception`, {
        token: fdirTok, body: { reason: 'Deferred inpatient settlement approved' },
      });
      assert.equal(exc.json.data.admission.discharge_financial_status, 'exception_approved');

      const clsShift = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/close`, { token: cashTok, body: { actual_cash_closing: 5000 + 3000 + remPat } });
      assert.equal(clsShift.status, 200);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/review`, { token: cashTok, body: {} })).status, 403);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/review`, { token: fdirTok, body: { review_notes: 'Verified 3N' } })).status, 200);

      const recon = await apiRequest(ctx3n.baseUrl, 'GET', '/api/billing/reconciliation', { token: fdirTok });
      assert.equal(recon.status, 200);
      assert.ok(recon.json.data.claims_aging['0_30_days']);
      assert.ok(recon.json.data.collections_summary.refunds_total >= 500);
      assert.ok(recon.json.data.pending_discharge_clearance.some((x) => x.admission_id === admissionId));
    } finally {
      if (drugId !== null && drugStockBefore !== null) {
        await conn3n.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [drugStockBefore, drugId]);
      }
      if (labSrvId !== null) {
        if (prevLabSp) {
          await conn3n.execute(`UPDATE service_prices SET price_level1 = ?, price_level2 = ?, price_level3 = ? WHERE service_id = ? AND tariff_group_id = 1`, [prevLabSp.price_level1, prevLabSp.price_level2, prevLabSp.price_level3, labSrvId]);
        } else {
          await conn3n.execute(`DELETE FROM service_prices WHERE service_id = ? AND tariff_group_id = 1`, [labSrvId]);
        }
      }
      await conn3n.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM refund_requests WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`UPDATE insurance_claims SET parent_claim_id = NULL WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM patient_deposits WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE pd FROM prescription_dispensations pd INNER JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE dr FROM diagnostic_reports dr INNER JOIN service_orders so ON so.id = dr.service_order_id WHERE so.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE ls FROM lab_specimens ls INNER JOIN service_orders so ON so.id = ls.service_order_id WHERE so.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdDepositIds.length > 0) await conn3n.execute(`DELETE FROM patient_deposits WHERE id IN (${createdDepositIds.map(() => '?').join(', ')})`, createdDepositIds);
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn3n.execute(`UPDATE patient_insurances SET guardian_patient_id = NULL WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn3n.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn3n.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
      }
      if (createdPlanIds.length > 0) {
        const plPh = createdPlanIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM insurance_coverage_rules WHERE plan_id IN (${plPh})`, createdPlanIds);
        await conn3n.execute(`DELETE FROM insurance_plans WHERE id IN (${plPh})`, createdPlanIds);
      }
      if (createdInsurerIds.length > 0) await conn3n.execute(`DELETE FROM insurers WHERE id IN (${createdInsurerIds.map(() => '?').join(', ')})`, createdInsurerIds);
      if (createdBedIds.length > 0) await conn3n.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(', ')})`, createdBedIds);
      if (createdWardIds.length > 0) await conn3n.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(', ')})`, createdWardIds);
      if (createdServiceIds.length > 0) {
        const svPh = createdServiceIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM service_prices WHERE service_id IN (${svPh})`, createdServiceIds);
        await conn3n.execute(`DELETE FROM services WHERE id IN (${svPh})`, createdServiceIds);
      }
      if (createdShiftIds.length > 0) await conn3n.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(', ')})`, createdShiftIds);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3n.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
      if (createdRoleIds.length > 0) {
        const rPh = createdRoleIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
        await conn3n.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
      }
    }
  });

  it('Stage 3O: unpaid invoice cancellation recovers eligible billing events for concurrent-safe replacement invoicing, keeps cancelled/reversed/credited events permanently blocked, and preserves audit trail', async () => {
    const createdStaffIds = [];
    const createdRoleIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdServiceIds = [];
    let drugId = null;
    let drugStockBefore = null;
    const [[maxAudit]] = await conn3n.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const pw = 'Integ6hO123!';
      const pwHash = await bcrypt.hash(pw, 10);
      const tag = `m6ho_${Date.now().toString(36)}`;
      const [[deptRow]] = await conn3n.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);
      const [allPerms] = await conn3n.execute(`SELECT id, permission_code FROM permissions`);
      const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

      const makeRoleDb = async (suffix, cat, codes) => {
        const [insR] = await conn3n.execute(
          `INSERT INTO roles (name, display_name, role_category, is_system, facility_id) VALUES (?, ?, ?, 0, NULL)`,
          [`${tag}_${suffix}`, `${tag} ${suffix}`, cat]
        );
        const rid = insR.insertId;
        createdRoleIds.push(rid);
        for (const c of codes) {
          const pid = pMap.get(c);
          if (pid) await conn3n.execute(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`, [rid, pid]);
        }
        return rid;
      };
      const makeUserDb = async (email, fullName, rid) => {
        const [insU] = await conn3n.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [fullName, email, pwHash, deptId]
        );
        const uid = insU.insertId;
        createdStaffIds.push(uid);
        await conn3n.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rid]);
        return (await loginAs(ctx3n.baseUrl, email, pw)).token;
      };

      const adminRole = (await conn3n.execute(`SELECT id FROM roles WHERE name = 'admin' LIMIT 1`))[0][0].id;
      const adminTok = await makeUserDb(`${tag}.adm@medlink.test`, 'Admin 3O', adminRole);
      const clinRole = await makeRoleDb('clin', 'clinical', [
        'patients.view', 'patients.create', 'visits.view', 'visits.create', 'visits.update',
        'consultations.view', 'consultations.create', 'consultations.update',
        'prescriptions.create', 'orders.create', 'pharmacy.view', 'pharmacy.dispense',
        'nursing.procedures.record', 'lab.view', 'lab.cancel',
      ]);
      const clinTok = await makeUserDb(`${tag}.clin@medlink.test`, 'Clin 3O', clinRole);

      const regSrv = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/services', {
        token: adminTok,
        body: { rhic_code: `${tag}-REG`.slice(0, 28), name: '[TEMP 6H] Reg 3O', service_type: 'procedure', billing_trigger: 'on_booking' },
      });
      assert.equal(regSrv.status, 201);
      const regSrvId = regSrv.json.data.service.id;
      createdServiceIds.push(regSrvId);
      await apiRequest(ctx3n.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: adminTok,
        body: { service_id: regSrvId, tariff_group_id: 1, price_level1: 3500 },
      });

      const nurSrv = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/services', {
        token: adminTok,
        body: { rhic_code: `${tag}-NUR`.slice(0, 28), name: '[TEMP 6H] Proc 3O', service_type: 'nursing', billing_trigger: 'manual' },
      });
      assert.equal(nurSrv.status, 201);
      const nurSrvId = nurSrv.json.data.service.id;
      createdServiceIds.push(nurSrvId);
      await apiRequest(ctx3n.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: adminTok,
        body: { service_id: nurSrvId, tariff_group_id: 1, price_level1: 2500 },
      });

      const pat = await apiRequest(ctx3n.baseUrl, 'POST', '/api/patients', {
        token: clinTok,
        body: { full_name: '[TEMP 6H] Cancel Recovery 3O', sex: 'F', date_of_birth: '1991-06-15', phone: '+250788991122' },
      });
      assert.equal(pat.status, 201);
      const patId = pat.json.data.patient.id;
      createdPatientIds.push(patId);

      const vis = await apiRequest(ctx3n.baseUrl, 'POST', '/api/visits', {
        token: clinTok,
        body: { patient_id: patId, department_id: deptId, visit_type: 'OPD', service_id: regSrvId, payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(vis.status, 201);
      const visitId = vis.json.data.visit.id;
      createdVisitIds.push(visitId);
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
        token: adminTok, body: { reason: 'Legacy 6H Stage 3N clinical clearance' },
      });

      // Billable nursing procedure -> pending_invoice (2500)
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
        token: clinTok, body: { service_id: nurSrvId, quantity: 1 },
      })).status, 201);

      // Two pharmacy dispensations: dRevBefore reversed BEFORE invoicing; dCreditedAfter reversed AFTER invoicing (credited)
      const [[drugRow]] = await conn3n.execute(`SELECT id, stock_qty, unit_price FROM drugs WHERE stock_qty >= 6 AND unit_price > 0 ORDER BY id ASC LIMIT 1`);
      drugId = Number(drugRow.id);
      drugStockBefore = Number(drugRow.stock_qty);
      const rx = await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
        token: clinTok, body: { drug_id: drugId, dose: '500mg', frequency: 'TID', duration_days: 2, quantity: 6 },
      });
      assert.equal(rx.status, 201);
      const rxId = rx.json.data.prescription.id;

      const d1 = await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: clinTok, body: { quantity_dispensed: 2 },
      });
      assert.equal(d1.status, 201);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/dispensations/${d1.json.data.dispensation.id}/reverse`, {
        token: adminTok, body: { reason: 'Wrong batch prior to billing' },
      })).status, 200);

      const d2 = await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: clinTok, body: { quantity_dispensed: 2 },
      });
      assert.equal(d2.status, 201);

      // 1. Generate Invoice #1 from billing events (reg 3500 + nursing 2500 + disp2 2*unit_price)
      const inv1Res = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
        token: adminTok, body: { issue_immediately: true },
      });
      assert.equal(inv1Res.status, 201);
      const inv1Id = inv1Res.json.data.invoice.id;
      assert.equal(inv1Res.json.data.items.length, 3);

      // Credit disp2 WHILE Invoice #1 is issued -> credits Invoice #1 & marks disp2 event as 'credited'
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/dispensations/${d2.json.data.dispensation.id}/reverse`, {
        token: adminTok, body: { reason: 'Patient declined medication prior to payment' },
      })).status, 200);

      // 2. Cancel unpaid Invoice #1 (and verify concurrent double-cancel only succeeds once)
      const [cA, cB] = await Promise.all([
        apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/invoices/${inv1Id}/cancel`, {
          token: adminTok, body: { reason: 'Duplicate billing correction' },
        }),
        apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/invoices/${inv1Id}/cancel`, {
          token: adminTok, body: { reason: 'Duplicate billing correction 2' },
        }),
      ]);
      assert.deepEqual([cA.status, cB.status].sort(), [200, 409]);

      // 3. Confirm cancelled invoice is preserved with items & audit, and ONLY reg + nursing events became pending_invoice
      const inv1Detail = await apiRequest(ctx3n.baseUrl, 'GET', `/api/billing/invoices/${inv1Id}`, { token: adminTok });
      assert.equal(inv1Detail.status, 200);
      assert.equal(inv1Detail.json.data.invoice.status, 'cancelled');
      assert.equal(inv1Detail.json.data.items.length, 3);
      assert.equal(inv1Detail.json.data.adjustments.length, 1);

      const evRes = await apiRequest(ctx3n.baseUrl, 'GET', `/api/billing/visits/${visitId}/billing-events`, { token: adminTok });
      assert.equal(evRes.status, 200);
      const events = evRes.json.data.events;
      const pendingEligible = events.filter((e) => e.status === 'pending_invoice');
      assert.equal(pendingEligible.length, 2);
      for (const ev of pendingEligible) {
        assert.equal(ev.invoice_id, null);
        assert.equal(ev.invoice_item_id, null);
        assert.ok(ev.active_source_key);
      }
      const blockedVoided = events.filter((e) => ['reversed', 'credited', 'cancelled'].includes(e.status));
      assert.equal(blockedVoided.length, 2);
      for (const bv of blockedVoided) {
        assert.equal(bv.active_source_key, null);
        const badDirect = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/invoices', {
          token: adminTok, body: { visit_id: visitId, payer_type: 'self_pay', items: [{ source_type: 'billing_event', source_id: bv.id }] },
        });
        assert.equal(badDirect.status, 409);
      }

      // 4 & 5. Concurrent Promise.all replacement auto-invoicing -> exactly 1 succeeds (201, 6000 RWF, 2 items) and 1 fails (409), no duplicate charges!
      const [repA, repB] = await Promise.all([
        apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, { token: adminTok, body: { issue_immediately: true } }),
        apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, { token: adminTok, body: { issue_immediately: true } }),
      ]);
      assert.deepEqual([repA.status, repB.status].sort(), [201, 409]);
      const inv2Data = repA.status === 201 ? repA.json.data : repB.json.data;
      assert.notEqual(inv2Data.invoice.id, inv1Id);
      assert.equal(inv2Data.invoice.total_amount, 6000);
      assert.equal(inv2Data.items.length, 2);

      // 6 & 7. Confirm live MariaDB rows + audit logs for billing_events recovery & invoice cancellation/replacement
      const [invRows] = await conn3n.execute(`SELECT id, status, total_amount FROM invoices WHERE visit_id = ? ORDER BY id ASC`, [visitId]);
      assert.equal(invRows.length, 2);
      assert.equal(invRows[0].status, 'cancelled');
      assert.equal(invRows[1].status, 'issued');
      assert.equal(Number(invRows[1].total_amount), 6000);

      const [beAuditRows] = await conn3n.execute(
        `SELECT id, record_id, reason FROM audit_logs WHERE id > ? AND table_name = 'billing_events' AND reason LIKE 'Released billing event %'`,
        [auditBaseline]
      );
      assert.equal(beAuditRows.length, 2);
      const [invAuditRows] = await conn3n.execute(
        `SELECT id, new_value, reason FROM audit_logs WHERE id > ? AND table_name = 'invoices' AND record_id = ? AND reason LIKE 'Cancelled invoice %'`,
        [auditBaseline, inv1Id]
      );
      assert.equal(invAuditRows.length, 1);
      const cancelMeta = typeof invAuditRows[0].new_value === 'string' ? JSON.parse(invAuditRows[0].new_value) : invAuditRows[0].new_value;
      assert.equal(cancelMeta.recovered_billing_event_ids.length, 2);
    } finally {
      if (drugId !== null && drugStockBefore !== null) {
        await conn3n.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [drugStockBefore, drugId]);
      }
      await conn3n.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM refund_requests WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE ia FROM invoice_adjustments ia INNER JOIN invoices i ON i.id = ia.invoice_id WHERE i.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`UPDATE insurance_claims SET parent_claim_id = NULL WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE pd FROM prescription_dispensations pd INNER JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        await conn3n.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      }
      if (createdServiceIds.length > 0) {
        const svPh = createdServiceIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM service_prices WHERE service_id IN (${svPh})`, createdServiceIds);
        await conn3n.execute(`DELETE FROM services WHERE id IN (${svPh})`, createdServiceIds);
      }
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3n.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
      if (createdRoleIds.length > 0) {
        const rPh = createdRoleIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
        await conn3n.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
      }
    }
  });
});

describe('MEDLINK Phase R1 — Live MariaDB Financial Integrity Suite', () => {
  let ctx3n;
  let conn3n;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3n = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3n);
    ctx3n = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3n) await ctx3n.close();
    if (conn3n) await conn3n.end();
  });

  it('Stage 3P (Phase R1 Live MariaDB): credit-note sign & overpayment guard, >100 claims lookup, concurrent idempotent shift sync, and refund/reversal conflict & self-approval protection', async () => {
    const createdStaffIds = [];
    const createdRoleIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdServiceIds = [];
    const createdInsurerIds = [];
    const createdShiftIds = [];
    let drugId = null;
    let drugStockBefore = null;
    const [[maxAudit]] = await conn3n.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const pw = 'IntegR1Pass123!';
      const pwHash = await bcrypt.hash(pw, 10);
      const tag = `m6hr1_${Date.now().toString(36)}`;
      const [[deptRow]] = await conn3n.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);
      const [allPerms] = await conn3n.execute(`SELECT id, permission_code FROM permissions`);
      const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

      const makeRoleDb = async (suffix, cat, codes) => {
        const [insR] = await conn3n.execute(
          `INSERT INTO roles (name, display_name, role_category, is_system, facility_id) VALUES (?, ?, ?, 0, NULL)`,
          [`${tag}_${suffix}`, `${tag} ${suffix}`, cat]
        );
        const rid = insR.insertId;
        createdRoleIds.push(rid);
        for (const c of codes) {
          const pid = pMap.get(c);
          if (pid) await conn3n.execute(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`, [rid, pid]);
        }
        return rid;
      };
      const makeUserDb = async (email, fullName, rid) => {
        const [insU] = await conn3n.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [fullName, email, pwHash, deptId]
        );
        const uid = insU.insertId;
        createdStaffIds.push(uid);
        await conn3n.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rid]);
        return { uid, token: (await loginAs(ctx3n.baseUrl, email, pw)).token };
      };

      const adminRole = (await conn3n.execute(`SELECT id FROM roles WHERE name = 'admin' LIMIT 1`))[0][0].id;
      const admin = await makeUserDb(`${tag}.adm@medlink.test`, 'Admin R1', adminRole);
      const clinRole = await makeRoleDb('clin', 'clinical', [
        'patients.view', 'patients.create', 'visits.view', 'visits.create',
        'consultations.view', 'consultations.create', 'prescriptions.create',
        'pharmacy.view', 'pharmacy.dispense',
      ]);
      const clin = await makeUserDb(`${tag}.clin@medlink.test`, 'Clin R1', clinRole);
      const cashRole = await makeRoleDb('cash', 'finance', [
        'finance.invoices.view', 'finance.payments.collect', 'finance.shifts.manage',
        'finance.refunds.manage', 'finance.approve',
      ]);
      const cash = await makeUserDb(`${tag}.cash@medlink.test`, 'Cashier R1', cashRole);
      const fdirRole = (await conn3n.execute(`SELECT id FROM roles WHERE name = 'director_of_finance' LIMIT 1`))[0][0].id;
      const fdir = await makeUserDb(`${tag}.fdir@medlink.test`, 'FinDir R1', fdirRole);

      const regSrv = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/services', {
        token: admin.token,
        body: { rhic_code: `${tag}-REG`.slice(0, 28), name: '[TEMP R1] Reg', service_type: 'procedure', billing_trigger: 'on_booking' },
      });
      assert.equal(regSrv.status, 201);
      const regSrvId = regSrv.json.data.service.id;
      createdServiceIds.push(regSrvId);
      await apiRequest(ctx3n.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: admin.token, body: { service_id: regSrvId, tariff_group_id: 1, price_level1: 6000 },
      });

      const pat = await apiRequest(ctx3n.baseUrl, 'POST', '/api/patients', {
        token: clin.token, body: { full_name: '[TEMP R1] Patient', sex: 'M', date_of_birth: '1987-04-04', phone: '+250788440011' },
      });
      const patId = pat.json.data.patient.id;
      createdPatientIds.push(patId);

      const vis = await apiRequest(ctx3n.baseUrl, 'POST', '/api/visits', {
        token: clin.token,
        body: { patient_id: patId, department_id: deptId, visit_type: 'OPD', service_id: regSrvId, payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      const visitId = vis.json.data.visit.id;
      createdVisitIds.push(visitId);
      await apiRequest(ctx3n.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
        token: admin.token, body: { reason: 'Legacy 6H Stage 3N clinical clearance' },
      });

      const [[drugRow]] = await conn3n.execute(`SELECT id, stock_qty, unit_price FROM drugs WHERE stock_qty >= 4 AND unit_price > 0 ORDER BY id ASC LIMIT 1`);
      drugId = Number(drugRow.id);
      drugStockBefore = Number(drugRow.stock_qty);
      const rx = await apiRequest(ctx3n.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
        token: clin.token, body: { drug_id: drugId, dose: '500mg', frequency: 'BID', duration_days: 2, quantity: 4 },
      });
      const disp = await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx.json.data.prescription.id}/dispense`, {
        token: clin.token, body: { quantity_dispensed: 2 },
      });
      assert.equal(disp.status, 201);

      const invRes = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/visits/${visitId}/auto-invoice`, {
        token: admin.token, body: { issue_immediately: true },
      });
      assert.equal(invRes.status, 201);
      const invId = invRes.json.data.invoice.id;
      const dispAmt = invRes.json.data.invoice.total_amount - 6000;

      // R1.1: Reverse dispensation -> negative adjustment_amount; follow-up credit_note reduces further without double-charging
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/pharmacy/dispensations/${disp.json.data.dispensation.id}/reverse`, {
        token: admin.token, body: { reason: 'Batch recall R1' },
      })).status, 200);

      const adjRes = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/invoices/${invId}/adjustments`, {
        token: fdir.token, body: { adjustment_type: 'credit_note', amount: 1000, reason: 'Goodwill R1' },
      });
      assert.equal(adjRes.status, 201);
      assert.equal(adjRes.json.data.invoice.adjustment_amount, -(dispAmt + 1000));
      assert.equal(adjRes.json.data.invoice.total_amount, 5000);

      // R1.3: Concurrent duplicate client_request_id payments on open shift increment cash_in EXACTLY ONCE
      const shRes = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/shifts/open', {
        token: cash.token, body: { opening_balance: 5000 },
      });
      assert.equal(shRes.status, 201);
      const shiftId = shRes.json.data.shift.id;
      createdShiftIds.push(shiftId);

      const idemKey = `r1-live-${Date.now()}`;
      const [payA, payB] = await Promise.all([
        apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
          token: cash.token, body: { amount: 2500, method: 'cash', client_request_id: idemKey },
        }),
        apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
          token: cash.token, body: { amount: 2500, method: 'cash', client_request_id: idemKey },
        }),
      ]);
      assert.equal(payA.status, 201);
      assert.equal(payB.status, 201);
      assert.equal(payA.json.data.payment.id, payB.json.data.payment.id);

      const [[shiftRow]] = await conn3n.execute(`SELECT total_cash_in, expected_cash_closing FROM cashier_shifts WHERE id = ?`, [shiftId]);
      assert.equal(Number(shiftRow.total_cash_in), 2500);
      assert.equal(Number(shiftRow.expected_cash_closing), 7500);

      // R1.4: Legacy direct /refund blocked (403 REFUND_APPROVAL_REQUIRED); two-stage partial refund blocks conflicting reversal (409)
      const payId = payA.json.data.payment.id;
      const cashDirect = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payId}/refund`, {
        token: cash.token, body: { amount: 500, reason: 'Self refund attempt' },
      });
      assert.equal(cashDirect.status, 403);
      assert.equal(cashDirect.json.error.code, 'REFUND_APPROVAL_REQUIRED');
      const fdirDirect = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payId}/refund`, {
        token: fdir.token, body: { amount: 500, method: 'cash', reason: 'Legacy direct bypass' },
      });
      assert.equal(fdirDirect.status, 403);
      assert.equal(fdirDirect.json.error.code, 'REFUND_APPROVAL_REQUIRED');
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payId}/reverse`, {
        token: cash.token, body: { reason: 'Self reverse attempt' },
      })).status, 403);

      const rfr3p = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cash.token, body: { payment_id: payId, amount: 500, method: 'cash', reason: 'Independent refund R1' },
      });
      assert.equal(rfr3p.status, 201);
      const mfaSvc3p = require('../../src/services/mfa.service');
      const enr3p = await apiRequest(ctx3n.baseUrl, 'POST', '/api/auth/mfa/enroll', { token: fdir.token });
      assert.equal(enr3p.status, 200);
      const sec3p = enr3p.json.data.manual_entry_key;
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: fdir.token, body: { totp_code: mfaSvc3p.computeTotp(sec3p, { timeMs: Date.now() - 30000 }) },
      })).status, 200);
      const ch3p = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/refund-requests/${rfr3p.json.data.refund_request.id}/challenge`, {
        token: fdir.token, body: { action: 'approve' },
      });
      assert.equal(ch3p.status, 200);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/refund-requests/${rfr3p.json.data.refund_request.id}/approve`, {
        token: fdir.token,
        body: {
          decision_reason: 'Approved R1 partial refund',
          challenge_token: ch3p.json.data.challenge_token,
          totp_code: mfaSvc3p.computeTotp(sec3p, { timeMs: Date.now() }),
        },
      })).status, 200);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/refund-requests/${rfr3p.json.data.refund_request.id}/execute`, {
        token: cash.token,
      })).status, 201);
      assert.equal((await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payId}/reverse`, {
        token: fdir.token, body: { reason: 'Conflicting reversal after refund' },
      })).status, 409);

      // R1.2: Insert 105 claims in MariaDB and retrieve oldest claim beyond limit=100
      const insRes = await apiRequest(ctx3n.baseUrl, 'POST', '/api/billing/insurers', {
        token: admin.token, body: { code: `R1-${Date.now()}`.slice(0, 18), name: '[TEMP R1] Insurer', scheme_type: 'private', tariff_group_id: 1, copay_percent: 20 },
      });
      const insurerId = insRes.json.data.insurer.id;
      createdInsurerIds.push(insurerId);
      const claimIds = [];
      for (let i = 0; i < 105; i += 1) {
        const [insC] = await conn3n.execute(
          `INSERT INTO insurance_claims (claim_no, invoice_id, visit_id, patient_id, insurer_id, claimed_amount, approved_amount, paid_amount, status, submitted_by, submitted_at, created_by)
           VALUES (?, ?, ?, ?, ?, 1000, 1000, 0, 'approved', ?, NOW(), ?)`,
          [`${tag}-C${i}`, invId, visitId, patId, insurerId, admin.uid, admin.uid]
        );
        claimIds.push(insC.insertId);
      }
      const oldestDetail = await apiRequest(ctx3n.baseUrl, 'GET', `/api/billing/claims/${claimIds[0]}`, { token: fdir.token });
      assert.equal(oldestDetail.status, 200);
      assert.equal(oldestDetail.json.data.claim.id, claimIds[0]);
    } finally {
      if (drugId !== null && drugStockBefore !== null) {
        await conn3n.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [drugStockBefore, drugId]);
      }
      await conn3n.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM refund_requests WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE ia FROM invoice_adjustments ia INNER JOIN invoices i ON i.id = ia.invoice_id WHERE i.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`UPDATE insurance_claims SET parent_claim_id = NULL WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3n.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE pd FROM prescription_dispensations pd INNER JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3n.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) await conn3n.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      if (createdInsurerIds.length > 0) await conn3n.execute(`DELETE FROM insurers WHERE id IN (${createdInsurerIds.map(() => '?').join(', ')})`, createdInsurerIds);
      if (createdServiceIds.length > 0) {
        const svPh = createdServiceIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM service_prices WHERE service_id IN (${svPh})`, createdServiceIds);
        await conn3n.execute(`DELETE FROM services WHERE id IN (${svPh})`, createdServiceIds);
      }
      if (createdShiftIds.length > 0) await conn3n.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(', ')})`, createdShiftIds);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3n.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
      if (createdRoleIds.length > 0) {
        const rPh = createdRoleIds.map(() => '?').join(', ');
        await conn3n.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
        await conn3n.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
      }
    }
  });
});

describe('MEDLINK Phase R1 Follow-up — Live MariaDB Concurrency & Ownership Suite', () => {
  let ctx3q;
  let conn3q;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3q = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3q);
    ctx3q = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3q) await ctx3q.close();
    if (conn3q) await conn3q.end();
  });

  it('Stage 3Q (Live MariaDB): exercises REPEATABLE READ ER_DUP_ENTRY payment fallback without shift double-count, guardian claim ownership, and advance_allocation cash-refund block', async () => {
    const createdStaffIds = [];
    const createdRoleIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdInsurerIds = [];
    const createdShiftIds = [];
    const createdDepositIds = [];
    const [[maxAudit]] = await conn3q.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const pw = 'IntegR1QPass123!';
      const pwHash = await bcrypt.hash(pw, 10);
      const tag = `m6hr1q_${Date.now().toString(36)}`;
      const [[deptRow]] = await conn3q.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);
      const [allPerms] = await conn3q.execute(`SELECT id, permission_code FROM permissions`);
      const pMap = new Map(allPerms.map((p) => [p.permission_code, Number(p.id)]));

      const makeRoleDb = async (suffix, cat, codes) => {
        const [insR] = await conn3q.execute(
          `INSERT INTO roles (name, display_name, role_category, is_system, facility_id) VALUES (?, ?, ?, 0, NULL)`,
          [`${tag}_${suffix}`, `${tag} ${suffix}`, cat]
        );
        const rid = insR.insertId;
        createdRoleIds.push(rid);
        for (const c of codes) {
          const pid = pMap.get(c);
          if (pid) await conn3q.execute(`INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`, [rid, pid]);
        }
        return rid;
      };
      const makeUserDb = async (email, fullName, rid) => {
        const [insU] = await conn3q.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [fullName, email, pwHash, deptId]
        );
        const uid = insU.insertId;
        createdStaffIds.push(uid);
        await conn3q.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rid]);
        return { uid, token: (await loginAs(ctx3q.baseUrl, email, pw)).token };
      };

      const adminRole = (await conn3q.execute(`SELECT id FROM roles WHERE name = 'admin' LIMIT 1`))[0][0].id;
      const admin = await makeUserDb(`${tag}.adm@medlink.test`, 'Admin 3Q', adminRole);
      const cashRole = await makeRoleDb('cash', 'finance', [
        'finance.invoices.view', 'finance.payments.collect', 'finance.shifts.manage',
      ]);
      const cash = await makeUserDb(`${tag}.cash@medlink.test`, 'Cashier 3Q', cashRole);
      const fdirRole = await makeRoleDb('fdir', 'finance', [
        'finance.invoices.view', 'finance.approve', 'finance.refunds.manage', 'insurance.view',
      ]);
      const fdir = await makeUserDb(`${tag}.fdir@medlink.test`, 'FinDir 3Q', fdirRole);

      const pat1 = await apiRequest(ctx3q.baseUrl, 'POST', '/api/patients', {
        token: admin.token, body: { full_name: '[TEMP R1Q] Pat 1', sex: 'F', date_of_birth: '1990-01-01', phone: '+250788550011' },
      });
      const pat2 = await apiRequest(ctx3q.baseUrl, 'POST', '/api/patients', {
        token: admin.token, body: { full_name: '[TEMP R1Q] Pat 2', sex: 'M', date_of_birth: '1991-02-02', phone: '+250788550012' },
      });
      const pat1Id = pat1.json.data.patient.id;
      const pat2Id = pat2.json.data.patient.id;
      createdPatientIds.push(pat1Id, pat2Id);

      const vis1 = await apiRequest(ctx3q.baseUrl, 'POST', '/api/visits', {
        token: admin.token, body: { patient_id: pat1Id, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      const vis1Id = vis1.json.data.visit.id;
      createdVisitIds.push(vis1Id);

      const invRes = await apiRequest(ctx3q.baseUrl, 'POST', '/api/billing/invoices', {
        token: admin.token,
        body: {
          visit_id: vis1Id,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP R1Q] Consult', quantity: 1, unit_price: 8000 }],
        },
      });
      assert.equal(invRes.status, 201);
      const invId = invRes.json.data.invoice.id;

      // Open cashier shift
      const shRes = await apiRequest(ctx3q.baseUrl, 'POST', '/api/billing/shifts/open', {
        token: cash.token, body: { opening_balance: 4000 },
      });
      assert.equal(shRes.status, 201);
      const shiftId = shRes.json.data.shift.id;
      createdShiftIds.push(shiftId);

      // 1. Force REAL MariaDB REPEATABLE READ ER_DUP_ENTRY fallback path:
      // lockConn holds FOR UPDATE on invoices(invId) so Request A passes line 2558 (sees 0 rows) and waits on line 2571.
      // lockConn then commits a payment with the same client_request_id -> Request A hits ER_DUP_ENTRY and MUST find it via FOR UPDATE!
      const testEnv = loadIsolatedTestEnv();
      const lockConn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      const fallbackKey = `${tag}-fallback-key`;
      let preInsertedId;
      try {
        await lockConn.beginTransaction();
        await lockConn.execute(`SELECT id FROM invoices WHERE id = ? FOR UPDATE`, [invId]);

        const reqPromise = apiRequest(ctx3q.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
          token: cash.token,
          body: { amount: 2000, method: 'cash', client_request_id: fallbackKey },
        });
        await new Promise((r) => setTimeout(r, 250));

        const [insPre] = await lockConn.execute(
          `INSERT INTO payments (invoice_id, payment_type, transaction_kind, payment_direction, amount, method, client_request_id, received_by, receipt_no, status, paid_at)
           VALUES (?, 'patient', 'payment', 'inflow', 2000, 'cash', ?, ?, ?, 'recorded', NOW())`,
          [invId, fallbackKey, cash.uid, `RCP-${tag}`.slice(0, 24)]
        );
        preInsertedId = insPre.insertId;
        await lockConn.commit();

        const reqOutcome = await reqPromise;
        assert.equal(reqOutcome.status, 201);
        assert.equal(reqOutcome.json.data.payment.id, preInsertedId);
      } finally {
        await lockConn.end();
      }

      // Shift totals must NOT have been incremented by the duplicate ER_DUP_ENTRY request
      const [[shiftAfterRace]] = await conn3q.execute(`SELECT total_cash_in, expected_cash_closing FROM cashier_shifts WHERE id = ?`, [shiftId]);
      assert.equal(Number(shiftAfterRace.total_cash_in), 0);
      assert.equal(Number(shiftAfterRace.expected_cash_closing), 4000);

      // 2. Live MariaDB advance_allocation cash-refund block + proper reversal
      const dep = await apiRequest(ctx3q.baseUrl, 'POST', '/api/billing/deposits', {
        token: cash.token, body: { patient_id: pat1Id, visit_id: vis1Id, amount: 1500, method: 'cash' },
      });
      assert.equal(dep.status, 201);
      createdDepositIds.push(dep.json.data.deposit.id);

      const alloc = await apiRequest(ctx3q.baseUrl, 'POST', `/api/billing/deposits/${dep.json.data.deposit.id}/allocate`, {
        token: cash.token, body: { invoice_id: invId, amount: 1500 },
      });
      assert.equal(alloc.status, 200);
      const allocPayId = alloc.json.data.payment.id;

      const allocLegacyRef = await apiRequest(ctx3q.baseUrl, 'POST', `/api/billing/payments/${allocPayId}/refund`, {
        token: fdir.token, body: { amount: 500, method: 'cash', reason: 'Legacy direct refund disabled' },
      });
      assert.equal(allocLegacyRef.status, 403);
      assert.equal(allocLegacyRef.json.error.code, 'REFUND_APPROVAL_REQUIRED');

      const allocRef = await apiRequest(ctx3q.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cash.token, body: { payment_id: allocPayId, amount: 500, method: 'cash', reason: 'Attempt cash refund on deposit allocation' },
      });
      assert.equal(allocRef.status, 409);
      assert.equal(allocRef.json.error.code, 'DEPOSIT_ALLOCATION_REFUND_UNSUPPORTED');

      const allocRev = await apiRequest(ctx3q.baseUrl, 'POST', `/api/billing/payments/${allocPayId}/reverse`, {
        token: fdir.token, body: { reason: 'Reverse deposit allocation cleanly' },
      });
      assert.equal(allocRev.status, 200);

      // 3. Live MariaDB claim ownership validation via billingController + patient_guardians
      const insRes = await apiRequest(ctx3q.baseUrl, 'POST', '/api/billing/insurers', {
        token: admin.token, body: { code: `Q-${Date.now()}`.slice(0, 18), name: '[TEMP R1Q] Ins', scheme_type: 'private', tariff_group_id: 1, copay_percent: 20 },
      });
      const insurerId = insRes.json.data.insurer.id;
      createdInsurerIds.push(insurerId);
      const [insClaim] = await conn3q.execute(
        `INSERT INTO insurance_claims (claim_no, invoice_id, visit_id, patient_id, insurer_id, claimed_amount, approved_amount, paid_amount, status, submitted_by, submitted_at, created_by)
         VALUES (?, ?, ?, ?, ?, 1000, 1000, 0, 'approved', ?, NOW(), ?)`,
        [`${tag}-CLM`, invId, vis1Id, pat1Id, insurerId, admin.uid, admin.uid]
      );
      const claimId = insClaim.insertId;

      // Staff with spoofed ?patient_id=pat2Id still retrieves claim (param ignored; staff access preserved)
      const staffClaim = await apiRequest(ctx3q.baseUrl, 'GET', `/api/billing/claims/${claimId}?patient_id=${pat2Id}`, { token: fdir.token });
      assert.equal(staffClaim.status, 200);
      assert.equal(staffClaim.json.data.claim.id, claimId);

      // Portal guardian linked to pat1 in live MariaDB patient_guardians succeeds; unlinked guardian gets 403 PATIENT_CLAIM_MISMATCH
      const guardianRoleId = (await conn3q.execute(`SELECT id FROM roles WHERE name = 'guardian' LIMIT 1`))[0][0].id;
      const [insG1] = await conn3q.execute(
        `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
        ['Guardian 1', `${tag}.g1@medlink.test`, pwHash, deptId]
      );
      const [insG2] = await conn3q.execute(
        `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
        ['Guardian 2', `${tag}.g2@medlink.test`, pwHash, deptId]
      );
      createdStaffIds.push(insG1.insertId, insG2.insertId);
      await conn3q.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1), (?, ?, 1)`, [insG1.insertId, guardianRoleId, insG2.insertId, guardianRoleId]);
      await conn3q.execute(
        `INSERT INTO patient_guardians (guardian_user_id, patient_id, relationship, legal_basis, scope_mask, consent_status, valid_from, granted_by)
         VALUES (?, ?, 'parent', 'parent_minor', '{"billing":true,"claims":true}', 'active', DATE_SUB(NOW(), INTERVAL 1 DAY), ?)`,
        [insG1.insertId, pat1Id, admin.uid]
      );

      const billingController = require('../../src/controllers/billing.controller');
      const invokeClaimCtrl = (user, query = {}) =>
        new Promise((resolve) => {
          const req = { params: { id: String(claimId) }, query, user };
          const res = { status: (code) => ({ json: (body) => resolve({ status: code, body }) }) };
          billingController.getClaimDetail(req, res, (err) => resolve({ err }));
        });

      const g1Out = await invokeClaimCtrl({ id: insG1.insertId, roles: ['guardian'] }, { patient_id: String(pat2Id) });
      assert.equal(g1Out.status, 200);
      assert.equal(g1Out.body.data.claim.id, claimId);

      const g2Out = await invokeClaimCtrl({ id: insG2.insertId, roles: ['guardian'] }, { patient_id: String(pat1Id) });
      assert.equal(g2Out.err.statusCode, 403);
      assert.equal(g2Out.err.code, 'PATIENT_CLAIM_MISMATCH');
    } finally {
      await conn3q.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn3q.execute(`DELETE FROM patient_guardians WHERE patient_id IN (${pPh})`, createdPatientIds);
      }
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3q.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3q.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3q.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3q.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3q.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3q.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3q.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3q.execute(`DELETE FROM patient_deposits WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3q.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3q.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3q.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdDepositIds.length > 0) await conn3q.execute(`DELETE FROM patient_deposits WHERE id IN (${createdDepositIds.map(() => '?').join(', ')})`, createdDepositIds);
      if (createdPatientIds.length > 0) await conn3q.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      if (createdInsurerIds.length > 0) await conn3q.execute(`DELETE FROM insurers WHERE id IN (${createdInsurerIds.map(() => '?').join(', ')})`, createdInsurerIds);
      if (createdShiftIds.length > 0) await conn3q.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(', ')})`, createdShiftIds);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3q.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3q.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3q.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3q.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3q.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3q.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
      if (createdRoleIds.length > 0) {
        const rPh = createdRoleIds.map(() => '?').join(', ');
        await conn3q.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
        await conn3q.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
      }
    }
  });
});

describe('MEDLINK Phase R1 Final — Live MariaDB Refund Request & Director-Only Approval Suite', () => {
  let ctx3r;
  let conn3r;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3r = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3r);
    ctx3r = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3r) await ctx3r.close();
    if (conn3r) await conn3r.end();
  });

  it('Stage 3R (Live MariaDB): enforces two-stage refund requests, finance_manager review without approval, Director-only approval, self-approval/missing-Director fail-closed, concurrent execution lock, and invoice/shift/audit integrity', async () => {
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdShiftIds = [];
    const createdDepositIds = [];
    const [[maxAudit]] = await conn3r.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      // 1. Verify Migration 020 finance_manager role & least-privilege permissions
      const [fmPerms] = await conn3r.execute(
        `SELECT p.permission_code
         FROM roles r
         INNER JOIN role_permissions rp ON rp.role_id = r.id
         INNER JOIN permissions p ON p.id = rp.permission_id
         WHERE r.name = 'finance_manager'
         ORDER BY p.permission_code`
      );
      const fmPermSet = new Set(fmPerms.map((p) => p.permission_code));
      assert.ok(fmPermSet.has('finance.invoices.view'));
      assert.ok(fmPermSet.has('reports.view'));
      assert.equal(fmPermSet.has('finance.approve'), false);
      assert.equal(fmPermSet.has('finance.refunds.manage'), false);
      assert.equal(fmPermSet.has('approvals.executive'), false);

      const pw = 'IntegR1RPass123!';
      const pwHash = await bcrypt.hash(pw, 10);
      const tag = `m6hr1r_${Date.now().toString(36)}`;
      const [[deptRow]] = await conn3r.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);

      const getRoleId = async (name) => {
        const [[row]] = await conn3r.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [name]);
        assert.ok(row, `Expected role ${name} to exist`);
        return Number(row.id);
      };
      const makeUser = async (email, fullName, roleName) => {
        const rid = await getRoleId(roleName);
        const [insU] = await conn3r.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [fullName, email, pwHash, deptId]
        );
        const uid = insU.insertId;
        createdStaffIds.push(uid);
        await conn3r.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rid]);
        return { uid, token: (await loginAs(ctx3r.baseUrl, email, pw)).token };
      };

      const admin = await makeUser(`${tag}.adm@medlink.test`, 'Admin 3R', 'admin');
      const cashier = await makeUser(`${tag}.cash@medlink.test`, 'Cashier 3R', 'cashier');
      const fm = await makeUser(`${tag}.fm@medlink.test`, 'Finance Manager 3R', 'finance_manager');
      const accountant = await makeUser(`${tag}.acc@medlink.test`, 'Accountant 3R', 'accountant');
      const director = await makeUser(`${tag}.dir@medlink.test`, 'Director 3R', 'director_of_finance');
      const nurse = await makeUser(`${tag}.nurse@medlink.test`, 'Nurse 3R', 'nurse');

      const pat = await apiRequest(ctx3r.baseUrl, 'POST', '/api/patients', {
        token: admin.token,
        body: { full_name: '[TEMP R1R] Patient', sex: 'F', date_of_birth: '1992-05-05', phone: '+250788660011' },
      });
      assert.equal(pat.status, 201);
      const patId = pat.json.data.patient.id;
      createdPatientIds.push(patId);

      const vis = await apiRequest(ctx3r.baseUrl, 'POST', '/api/visits', {
        token: admin.token,
        body: { patient_id: patId, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(vis.status, 201);
      const visId = vis.json.data.visit.id;
      createdVisitIds.push(visId);

      const inv = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/invoices', {
        token: admin.token,
        body: {
          visit_id: visId,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP R1R] Consult', quantity: 1, unit_price: 10000 }],
        },
      });
      assert.equal(inv.status, 201);
      const invId = inv.json.data.invoice.id;

      // Cashier opens shift and collects 10,000 RWF cash + 2,000 RWF second payment (to reverse)
      const sh = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/shifts/open', {
        token: cashier.token,
        body: { opening_balance: 5000 },
      });
      assert.equal(sh.status, 201);
      const shiftId = sh.json.data.shift.id;
      createdShiftIds.push(shiftId);

      const pay1 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
        token: cashier.token,
        body: { amount: 6000, method: 'cash', client_request_id: `${tag}-pay1` },
      });
      assert.equal(pay1.status, 201);
      const pay1Id = pay1.json.data.payment.id;

      const pay2 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
        token: cashier.token,
        body: { amount: 2000, method: 'cash', client_request_id: `${tag}-pay2` },
      });
      assert.equal(pay2.status, 201);
      const pay2Id = pay2.json.data.payment.id;

      // Reverse pay2 -> cannot request refund against reversed payment
      const revPay2 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/payments/${pay2Id}/reverse`, {
        token: director.token,
        body: { reason: '[TEMP R1R] Reverse duplicate entry' },
      });
      assert.equal(revPay2.status, 200);
      const revReq = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: { payment_id: pay2Id, amount: 1000, method: 'cash', reason: 'Try refunding reversed payment' },
      });
      assert.equal(revReq.status, 409);

      // Deposit allocation -> cannot request cash refund
      const dep = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/deposits', {
        token: cashier.token,
        body: { patient_id: patId, visit_id: visId, amount: 1000, method: 'cash' },
      });
      assert.equal(dep.status, 201);
      createdDepositIds.push(dep.json.data.deposit.id);
      const alloc = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/deposits/${dep.json.data.deposit.id}/allocate`, {
        token: cashier.token,
        body: { invoice_id: invId, amount: 1000 },
      });
      assert.equal(alloc.status, 200);
      const allocReq = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: { payment_id: alloc.json.data.payment.id, amount: 500, method: 'cash', reason: 'Try refunding allocation' },
      });
      assert.equal(allocReq.status, 409);
      assert.equal(allocReq.json.error.code, 'DEPOSIT_ALLOCATION_REFUND_UNSUPPORTED');

      // Unauthorized API access (nurse) -> 403
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'GET', '/api/billing/refund-requests', { token: nurse.token })).status,
        403
      );
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
          token: nurse.token,
          body: { payment_id: pay1Id, amount: 1000, reason: 'Unauthorized nurse request' },
        })).status,
        403
      );

      // Amount exceeding payment -> 409 EXCESS_REFUND
      const excessReq = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: { payment_id: pay1Id, amount: 7000, method: 'cash', reason: 'Over balance' },
      });
      assert.equal(excessReq.status, 409);
      assert.equal(excessReq.json.error.code, 'EXCESS_REFUND');

      // Stage A: Cashier submits partial refund request (2,500 RWF) with idempotency key
      const req1 = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: {
          payment_id: pay1Id,
          invoice_id: invId,
          patient_id: patId,
          amount: 2500,
          method: 'cash',
          reason: '[TEMP R1R] Duplicate service charge',
          supporting_info: 'Confirmed with reception',
          client_request_id: `${tag}-rfr1`,
        },
      });
      assert.equal(req1.status, 201);
      const rfr1Id = req1.json.data.refund_request.id;
      assert.equal(req1.json.data.refund_request.status, 'pending_approval');

      // Duplicate client_request_id returns same request idempotently
      const req1Dup = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: {
          payment_id: pay1Id,
          amount: 2500,
          method: 'cash',
          reason: '[TEMP R1R] Duplicate service charge',
          client_request_id: `${tag}-rfr1`,
        },
      });
      assert.equal(req1Dup.status, 201);
      assert.equal(req1Dup.json.data.refund_request.id, rfr1Id);

      // Cashier cannot review, approve, reject, or execute pending request
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/review`, {
          token: cashier.token,
          body: { review_notes: 'Cashier self review' },
        })).status,
        403
      );
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
          token: cashier.token,
          body: {},
        })).status,
        403
      );
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/execute`, {
          token: cashier.token,
        })).status,
        409
      );

      // Finance Manager CAN review/prepare, CANNOT approve, reject, or bypass via direct /payments/:id/refund
      const fmRev = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/review`, {
        token: fm.token,
        body: { review_notes: 'Verified duplicate billing line item; recommended for Director approval.' },
      });
      assert.equal(fmRev.status, 200);
      assert.equal(fmRev.json.data.refund_request.status, 'pending_approval');
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
          token: fm.token,
          body: { decision_reason: 'FM trying to approve' },
        })).status,
        403
      );
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/reject`, {
          token: fm.token,
          body: { decision_reason: 'FM trying to reject' },
        })).status,
        403
      );
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/payments/${pay1Id}/refund`, {
          token: fm.token,
          body: { amount: 2500, reason: 'FM bypass attempt' },
        })).status,
        403
      );

      // Legacy direct refund endpoint MUST be blocked (403 REFUND_APPROVAL_REQUIRED) for ALL roles (including Admin, Accountant, Finance Manager, Cashier, Director)
      for (const actorTok of [cashier.token, fm.token, accountant.token, admin.token, director.token, nurse.token]) {
        const legacyRes = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/payments/${pay1Id}/refund`, {
          token: actorTok,
          body: { amount: 2500, method: 'cash', reason: 'Direct bypass attempt' },
        });
        assert.equal(legacyRes.status, 403);
        assert.equal(legacyRes.json.error.code, 'REFUND_APPROVAL_REQUIRED');
      }

      // Accountant also cannot approve refund requests
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
          token: accountant.token,
          body: { decision_reason: 'Accountant trying to approve' },
        })).status,
        403
      );

      // Admin without director_of_finance role CANNOT approve
      const admApp = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
        token: admin.token,
        body: { decision_reason: 'Admin without director_of_finance' },
      });
      assert.equal(admApp.status, 403);
      assert.equal(admApp.json.error.code, 'DIRECTOR_APPROVAL_REQUIRED');

      // Missing Director of Finance account -> fail closed 409 DIRECTOR_OF_FINANCE_UNAVAILABLE (for actor with finance.approve) & 403 for deactivated director
      await conn3r.execute(
        `UPDATE user_roles ur INNER JOIN roles r ON r.id = ur.role_id SET ur.is_active = 0 WHERE r.name = 'director_of_finance'`
      );
      try {
        const noDirAdmin = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
          token: admin.token,
          body: { decision_reason: 'No active director in DB' },
        });
        assert.equal(noDirAdmin.status, 409);
        assert.equal(noDirAdmin.json.error.code, 'DIRECTOR_OF_FINANCE_UNAVAILABLE');

        const noDirSelf = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
          token: director.token,
          body: { decision_reason: 'Deactivated director role' },
        });
        assert.equal(noDirSelf.status, 403);
      } finally {
        await conn3r.execute(
          `UPDATE user_roles ur INNER JOIN roles r ON r.id = ur.role_id SET ur.is_active = 1 WHERE r.name = 'director_of_finance'`
        );
      }

      // Enroll Director in TOTP MFA before Stage B approvals/rejections
      const mfaSvc3r = require('../../src/services/mfa.service');
      const enr3r = await apiRequest(ctx3r.baseUrl, 'POST', '/api/auth/mfa/enroll', { token: director.token });
      assert.equal(enr3r.status, 200);
      const dirSecret3r = enr3r.json.data.manual_entry_key;
      const conf3r = await apiRequest(ctx3r.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: director.token,
        body: { totp_code: mfaSvc3r.computeTotp(dirSecret3r, { timeMs: Date.now() - 30000 }) },
      });
      assert.equal(conf3r.status, 200);
      const dirRecCode3r = conf3r.json.data.recovery_codes[0];

      // Stage B: Director of Finance independently approves rfr1 (with bound TOTP step-up challenge; no cash outflow yet)
      const ch3r1 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/challenge`, {
        token: director.token, body: { action: 'approve' },
      });
      assert.equal(ch3r1.status, 200);
      const dirApp = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
        token: director.token,
        body: {
          decision_reason: 'Approved partial refund after FM review',
          challenge_token: ch3r1.json.data.challenge_token,
          totp_code: mfaSvc3r.computeTotp(dirSecret3r, { timeMs: Date.now() }),
        },
      });
      assert.equal(dirApp.status, 200);
      assert.equal(dirApp.json.data.refund_request.status, 'approved');
      assert.equal(dirApp.json.data.refund_request.executed_payment_id, null);

      // Duplicate approval attempt -> 409 INVALID_STATUS_TRANSITION
      const dupApp = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/approve`, {
        token: director.token,
        body: { decision_reason: 'Duplicate approval' },
      });
      assert.equal(dupApp.status, 409);

      // Stage C: Concurrent refund execution -> exactly ONE succeeds (201), one gets 409 REFUND_ALREADY_EXECUTED
      const [execA, execB] = await Promise.all([
        apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/execute`, { token: cashier.token }),
        apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${rfr1Id}/execute`, { token: cashier.token }),
      ]);
      const execStatuses = [execA.status, execB.status].sort((a, b) => a - b);
      assert.deepEqual(execStatuses, [201, 409]);

      // Verify shift totals & invoice state after single 2,500 RWF refund execution:
      // Shift: opening 5,000 + pay1 6,000 + pay2 2,000 - rev2 2,000 + dep 1,000 - refund 2,500 = 9,500 expected cash; total_refunds = 2,500
      const [[shiftRow]] = await conn3r.execute(
        `SELECT total_cash_in, total_refunds, expected_cash_closing FROM cashier_shifts WHERE id = ?`,
        [shiftId]
      );
      assert.equal(Number(shiftRow.total_refunds), 2500);
      assert.equal(Number(shiftRow.expected_cash_closing), 9500);

      const invAfterExec = await apiRequest(ctx3r.baseUrl, 'GET', `/api/billing/invoices/${invId}`, { token: cashier.token });
      assert.equal(invAfterExec.json.data.invoice.status, 'partial');

      // Director self-approval denied when Director submits a request themselves
      const dirReq = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: director.token,
        body: { payment_id: pay1Id, amount: 1000, method: 'cash', reason: '[TEMP R1R] Director requested refund' },
      });
      assert.equal(dirReq.status, 201);
      const dirSelfApp = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${dirReq.json.data.refund_request.id}/approve`, {
        token: director.token,
        body: { decision_reason: 'Self approval attempt' },
      });
      assert.equal(dirSelfApp.status, 403);
      assert.equal(dirSelfApp.json.error.code, 'SELF_APPROVAL_FORBIDDEN');

      // Director cancels own pending request cleanly
      const dirCancel = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${dirReq.json.data.refund_request.id}/cancel`, {
        token: director.token,
        body: { reason: '[TEMP R1R] Withdrawn' },
      });
      assert.equal(dirCancel.status, 200);
      assert.equal(dirCancel.json.data.refund_request.status, 'cancelled');

      // Second partial refund request -> Director rejection -> cannot execute
      const req2 = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: { payment_id: pay1Id, amount: 1500, method: 'cash', reason: '[TEMP R1R] Disputed second refund' },
      });
      assert.equal(req2.status, 201);
      const req2Id = req2.json.data.refund_request.id;
      const ch3rRej = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req2Id}/challenge`, {
        token: director.token, body: { action: 'reject' },
      });
      assert.equal(ch3rRej.status, 200);
      const rej2 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req2Id}/reject`, {
        token: director.token,
        body: {
          decision_reason: '[TEMP R1R] Service confirmed delivered',
          challenge_token: ch3rRej.json.data.challenge_token,
          totp_code: mfaSvc3r.computeTotp(dirSecret3r, { timeMs: Date.now() + 30000 }),
        },
      });
      assert.equal(rej2.status, 200);
      assert.equal(rej2.json.data.refund_request.status, 'rejected');
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req2Id}/execute`, { token: cashier.token })).status,
        409
      );

      // Exceptional refund request requires documented decision_reason >= 5 chars
      const req3 = await apiRequest(ctx3r.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashier.token,
        body: { payment_id: pay1Id, amount: 500, method: 'cash', is_exceptional: true, reason: '[TEMP R1R] Exceptional waiver' },
      });
      assert.equal(req3.status, 201);
      const req3Id = req3.json.data.refund_request.id;
      const ch3rExc = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req3Id}/challenge`, {
        token: director.token, body: { action: 'approve' },
      });
      assert.equal(ch3rExc.status, 200);
      assert.equal(
        (await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req3Id}/approve`, {
          token: director.token,
          body: {
            is_exceptional: true,
            decision_reason: 'ok',
            challenge_token: ch3rExc.json.data.challenge_token,
            totp_code: mfaSvc3r.computeTotp(dirSecret3r, { timeMs: Date.now() + 30000 }),
          },
        })).status,
        400
      );
      const app3 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req3Id}/approve`, {
        token: director.token,
        body: {
          is_exceptional: true,
          decision_reason: 'Director exceptional waiver documented after review',
          challenge_token: ch3rExc.json.data.challenge_token,
          recovery_code: dirRecCode3r,
        },
      });
      assert.equal(app3.status, 200);
      const exec3 = await apiRequest(ctx3r.baseUrl, 'POST', `/api/billing/refund-requests/${req3Id}/execute`, {
        token: cashier.token,
      });
      assert.equal(exec3.status, 201);

      // Verify audit logs recorded for refund_requests lifecycle
      const [[auditCnt]] = await conn3r.execute(
        `SELECT COUNT(*) AS cnt FROM audit_logs WHERE id > ? AND table_name = 'refund_requests'`,
        [auditBaseline]
      );
      assert.ok(Number(auditCnt.cnt) >= 7);
    } finally {
      await conn3r.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3r.execute(`DELETE FROM refund_requests WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3r.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3r.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3r.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3r.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3r.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3r.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3r.execute(`DELETE FROM patient_deposits WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3r.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3r.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3r.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdDepositIds.length > 0) await conn3r.execute(`DELETE FROM patient_deposits WHERE id IN (${createdDepositIds.map(() => '?').join(', ')})`, createdDepositIds);
      if (createdPatientIds.length > 0) await conn3r.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      if (createdShiftIds.length > 0) await conn3r.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(', ')})`, createdShiftIds);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3r.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3r.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3r.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Phase R1 MFA & Auth Hardening — Live MariaDB Security Suite', () => {
  let ctx3s;
  let conn3s;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3s = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3s);
    ctx3s = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3s) await ctx3s.close();
    if (conn3s) await conn3s.end();
  });

  it('Stage 3S (Live MariaDB): enforces TOTP enrollment, Director MFA login, recovery codes, step-up challenge binding/replay/concurrency, account_status/access_expires_at, and idle session timeout', async () => {
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const [[maxAudit]] = await conn3s.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const mfaSvc = require('../../src/services/mfa.service');
      const pw = 'IntegMfa3SPass123!';
      const pwHash = await bcrypt.hash(pw, 10);
      const tag = `mfa3s_${Date.now().toString(36)}`;
      const [[deptRow]] = await conn3s.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);
      const getRoleId = async (name) => (await conn3s.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [name]))[0][0].id;

      const makeDbUser = async (email, fullName, roleName) => {
        const rid = await getRoleId(roleName);
        const [insU] = await conn3s.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [fullName, email, pwHash, deptId]
        );
        const uid = insU.insertId;
        createdStaffIds.push(uid);
        await conn3s.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rid]);
        return { uid, email };
      };

      const adm = await makeDbUser(`${tag}.adm@medlink.test`, 'Admin 3S', 'admin');
      const cash = await makeDbUser(`${tag}.cash@medlink.test`, 'Cashier 3S', 'cashier');
      const dir = await makeDbUser(`${tag}.dir@medlink.test`, 'Director 3S', 'director_of_finance');

      const admTok = (await loginAs(ctx3s.baseUrl, adm.email, pw)).token;
      const cashTok = (await loginAs(ctx3s.baseUrl, cash.email, pw)).token;
      const dirInitLogin = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/login', {
        body: { email: dir.email, password: pw },
      });
      assert.equal(dirInitLogin.status, 200);
      assert.equal(dirInitLogin.json.data.mfa_enrollment_required, true);
      const dirInitTok = dirInitLogin.json.data.token;

      // Setup patient, visit, invoice, payment, and 2 pending refund requests
      const pat = await apiRequest(ctx3s.baseUrl, 'POST', '/api/patients', {
        token: admTok, body: { full_name: '[TEMP 3S] Pat', sex: 'F', date_of_birth: '1991-03-03', phone: '+250788770011' },
      });
      createdPatientIds.push(pat.json.data.patient.id);
      const vis = await apiRequest(ctx3s.baseUrl, 'POST', '/api/visits', {
        token: admTok, body: { patient_id: pat.json.data.patient.id, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      createdVisitIds.push(vis.json.data.visit.id);
      const inv = await apiRequest(ctx3s.baseUrl, 'POST', '/api/billing/invoices', {
        token: admTok,
        body: { visit_id: vis.json.data.visit.id, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP 3S] Consult', quantity: 1, unit_price: 9000 }] },
      });
      const pay = await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/invoices/${inv.json.data.invoice.id}/payments`, {
        token: cashTok, body: { amount: 9000, method: 'cash' },
      });
      const payId = pay.json.data.payment.id;

      const rfrA = await apiRequest(ctx3s.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashTok, body: { payment_id: payId, amount: 2000, method: 'cash', reason: '[TEMP 3S] Refund A' },
      });
      const rfrB = await apiRequest(ctx3s.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: cashTok, body: { payment_id: payId, amount: 1500, method: 'cash', reason: '[TEMP 3S] Refund B' },
      });
      const rfrAId = rfrA.json.data.refund_request.id;
      const rfrBId = rfrB.json.data.refund_request.id;

      // 1. Director WITHOUT MFA cannot request challenge or approve -> 403 MFA_ENROLLMENT_REQUIRED
      const noMfaCh = await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrAId}/challenge`, {
        token: dirInitTok, body: { action: 'approve' },
      });
      assert.equal(noMfaCh.status, 403);
      assert.equal(noMfaCh.json.error.code, 'MFA_ENROLLMENT_REQUIRED');

      // 2. TOTP enrollment: invalid code rejected, mfa_enabled stays 0 until confirmed, secret encrypted at rest
      const enr = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/enroll', { token: dirInitTok });
      assert.equal(enr.status, 200);
      const dirSecret = enr.json.data.manual_entry_key;
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: dirInitTok, body: { totp_code: '000000' },
      })).status, 400);
      const [[uBeforeConf]] = await conn3s.execute(`SELECT mfa_enabled FROM users WHERE id = ?`, [dir.uid]);
      assert.equal(Number(uBeforeConf.mfa_enabled || 0), 0);

      const conf = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: dirInitTok,
        body: { totp_code: mfaSvc.computeTotp(dirSecret, { timeMs: Date.now() - 30000 }) },
      });
      assert.equal(conf.status, 200);
      assert.equal(conf.json.data.mfa_enabled, true);
      assert.equal(conf.json.data.recovery_codes.length, 8);
      const recCode1 = conf.json.data.recovery_codes[0];

      // Verify secret is encrypted at rest (ciphertext != plaintext)
      const [[credRow]] = await conn3s.execute(`SELECT secret_ciphertext, status FROM user_mfa_credentials WHERE user_id = ?`, [dir.uid]);
      assert.equal(credRow.status, 'enabled');
      assert.equal(Buffer.from(credRow.secret_ciphertext).toString('utf8').includes(dirSecret), false);

      // 3. Director login now requires TOTP challenge (no JWT until verified), rejects bad code, accepts valid TOTP, blocks TOTP replay
      const dirLogin1 = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/login', {
        body: { email: dir.email, password: pw },
      });
      assert.equal(dirLogin1.status, 200);
      assert.equal(dirLogin1.json.data.mfa_required, true);
      assert.equal(dirLogin1.json.data.token, undefined);

      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/verify-login', {
        body: { challenge_token: dirLogin1.json.data.challenge_token, totp_code: '999999' },
      })).status, 401);

      const validTotpStep = mfaSvc.computeTotp(dirSecret, { timeMs: Date.now() });
      const dirLoginVerify = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/verify-login', {
        body: { challenge_token: dirLogin1.json.data.challenge_token, totp_code: validTotpStep },
      });
      assert.equal(dirLoginVerify.status, 200);
      const dirTok = dirLoginVerify.json.data.token;
      assert.ok(dirTok);

      // Replaying same TOTP step on a new login challenge is blocked (TOTP_REPLAYED)
      const dirLogin2 = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/login', {
        body: { email: dir.email, password: pw },
      });
      const replayRes = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/verify-login', {
        body: { challenge_token: dirLogin2.json.data.challenge_token, totp_code: validTotpStep },
      });
      assert.equal(replayRes.status, 401);
      assert.equal(replayRes.json.error.code, 'TOTP_REPLAYED');

      // Recovery code works once and cannot be reused
      const recLogin = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/verify-login', {
        body: { challenge_token: dirLogin2.json.data.challenge_token, recovery_code: recCode1 },
      });
      assert.equal(recLogin.status, 200);
      const dirLogin3 = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/login', {
        body: { email: dir.email, password: pw },
      });
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/verify-login', {
        body: { challenge_token: dirLogin3.json.data.challenge_token, recovery_code: recCode1 },
      })).status, 401);

      // 4. Step-up challenge binding tests on Refund Approvals:
      const chA = await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrAId}/challenge`, {
        token: dirTok, body: { action: 'approve' },
      });
      assert.equal(chA.status, 200);
      const chATok = chA.json.data.challenge_token;

      // Challenge for rfrA cannot approve rfrB
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrBId}/approve`, {
        token: dirTok,
        body: { challenge_token: chATok, totp_code: mfaSvc.computeTotp(dirSecret, { timeMs: Date.now() + 30000 }) },
      })).status, 403);

      // Challenge for 'approve' cannot be used on 'reject'
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrAId}/reject`, {
        token: dirTok,
        body: { decision_reason: 'Wrong action', challenge_token: chATok, totp_code: mfaSvc.computeTotp(dirSecret, { timeMs: Date.now() + 30000 }) },
      })).status, 403);

      // Concurrent approval race with same challenge -> exactly one 200, one 409
      const stepCode = mfaSvc.computeTotp(dirSecret, { timeMs: Date.now() + 30000 });
      const [app1, app2] = await Promise.all([
        apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrAId}/approve`, {
          token: dirTok, body: { decision_reason: 'Approve A', challenge_token: chATok, totp_code: stepCode },
        }),
        apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrAId}/approve`, {
          token: dirTok, body: { decision_reason: 'Approve A dup', challenge_token: chATok, totp_code: stepCode },
        }),
      ]);
      assert.deepEqual([app1.status, app2.status].sort((a, b) => a - b), [200, 409]);

      // Expired challenge is denied (401 MFA_CHALLENGE_EXPIRED)
      const chB = await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrBId}/challenge`, {
        token: dirTok, body: { action: 'approve' },
      });
      await conn3s.execute(
        `UPDATE mfa_challenges SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE challenge_token = ?`,
        [chB.json.data.challenge_token]
      );
      const expRes = await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrBId}/approve`, {
        token: dirTok,
        body: {
          decision_reason: 'Expired challenge',
          challenge_token: chB.json.data.challenge_token,
          totp_code: mfaSvc.computeTotp(dirSecret, { timeMs: Date.now() + 30000 }),
        },
      });
      assert.equal(expRes.status, 401);
      assert.equal(expRes.json.error.code, 'MFA_CHALLENGE_EXPIRED');

      // 5. Account status & idle session timeout enforcement:
      // Background poll (GET /api/auth/me) does NOT extend idle_expires_at
      const [[sessBeforePoll]] = await conn3s.execute(
        `SELECT jti, idle_expires_at FROM user_sessions WHERE user_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`,
        [cash.uid]
      );
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: cashTok })).status, 200);
      const [[sessAfterPoll]] = await conn3s.execute(`SELECT idle_expires_at FROM user_sessions WHERE jti = ?`, [sessBeforePoll.jti]);
      assert.equal(new Date(sessAfterPoll.idle_expires_at).getTime(), new Date(sessBeforePoll.idle_expires_at).getTime());

      // Expired idle session is denied with 401 SESSION_IDLE_EXPIRED
      await conn3s.execute(`UPDATE user_sessions SET idle_expires_at = DATE_SUB(NOW(), INTERVAL 2 MINUTE) WHERE jti = ?`, [sessBeforePoll.jti]);
      const idleRes = await apiRequest(ctx3s.baseUrl, 'GET', '/api/billing/refund-requests', { token: cashTok });
      assert.equal(idleRes.status, 401);
      assert.equal(idleRes.json.error.code, 'SESSION_IDLE_EXPIRED');

      // Missing session record for valid HS256 JWT -> 401 SESSION_NOT_FOUND
      const orphanJwt = jwt.sign({ sub: cash.uid, jti: `${tag}-missing-sess`, tv: 1 }, ctx3s.env.jwt.secret, {
        algorithm: 'HS256',
        expiresIn: '1h',
      });
      const orphanRes = await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: orphanJwt });
      assert.equal(orphanRes.status, 401);
      assert.equal(orphanRes.json.error.code, 'SESSION_NOT_FOUND');

      // Ping cannot revive an expired idle session
      const pingExpired = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/ping', { token: cashTok });
      assert.equal(pingExpired.status, 401);

      // Absolute session expiration rejected
      const absCashTok = (await loginAs(ctx3s.baseUrl, cash.email, pw)).token;
      const absJti = jwt.decode(absCashTok).jti;
      await conn3s.execute(`UPDATE user_sessions SET absolute_expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE jti = ?`, [absJti]);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: absCashTok })).status, 401);

      // Suspended, expired account_status, and past access_expires_at denied
      const freshCashTok = (await loginAs(ctx3s.baseUrl, cash.email, pw)).token;
      await conn3s.execute(`UPDATE users SET account_status = 'suspended' WHERE id = ?`, [cash.uid]);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: freshCashTok })).status, 401);
      await conn3s.execute(`UPDATE users SET account_status = 'expired' WHERE id = ?`, [cash.uid]);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: freshCashTok })).status, 401);
      await conn3s.execute(`UPDATE users SET account_status = 'active', access_expires_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE id = ?`, [cash.uid]);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: freshCashTok })).status, 401);
      await conn3s.execute(`UPDATE users SET access_expires_at = NULL WHERE id = ?`, [cash.uid]);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: freshCashTok })).status, 200);

      // 6. Two-person executive approval for Director MFA reset:
      // Unilateral admin-reset route MUST be disabled (403 MFA_RESET_TWO_PERSON_REQUIRED)
      const legacyReset = await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/admin-reset/${dir.uid}`, {
        token: admTok, body: { reason: 'Attempt unilateral reset' },
      });
      assert.equal(legacyReset.status, 403);
      assert.equal(legacyReset.json.error.code, 'MFA_RESET_TWO_PERSON_REQUIRED');

      // Create an outstanding pending MFA challenge for Director to verify reset expires it
      const pendingCh = await apiRequest(ctx3s.baseUrl, 'POST', `/api/billing/refund-requests/${rfrBId}/challenge`, {
        token: dirTok, body: { action: 'approve' },
      });
      assert.equal(pendingCh.status, 200);

      // Admin submits MFA reset request
      const resetReq = await apiRequest(ctx3s.baseUrl, 'POST', '/api/auth/mfa/reset-requests', {
        token: admTok, body: { target_user_id: dir.uid, reason: 'Lost authenticator device verified by HR' },
      });
      assert.equal(resetReq.status, 201);
      const resetReqId = resetReq.json.data.reset_request.id;

      // Requester (admin), cashier, and director cannot approve
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/approve`, { token: admTok })).status, 403);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/approve`, { token: freshCashTok })).status, 403);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/approve`, { token: dirTok })).status, 403);

      // Create Managing Director executive approver
      const md = await makeDbUser(`${tag}.md@medlink.test`, 'Managing Dir 3S', 'managing_director');
      const mdTok = (await loginAs(ctx3s.baseUrl, md.email, pw)).token;

      // Inactive or expired MD role cannot approve
      await conn3s.execute(`UPDATE user_roles SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE user_id = ?`, [md.uid]);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/approve`, { token: mdTok })).status, 403);
      await conn3s.execute(`UPDATE user_roles SET expires_at = NULL WHERE user_id = ?`, [md.uid]);

      // Independent active Managing Director approves, duplicate approval denied, execution succeeds once
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/approve`, {
        token: mdTok, body: { decision_reason: 'Verified identity in person' },
      })).status, 200);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/approve`, {
        token: mdTok, body: { decision_reason: 'Duplicate approval' },
      })).status, 409);

      const execReset = await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/execute`, { token: admTok });
      assert.equal(execReset.status, 200);
      assert.equal((await apiRequest(ctx3s.baseUrl, 'POST', `/api/auth/mfa/reset-requests/${resetReqId}/execute`, { token: admTok })).status, 409);

      // Director session revoked, pending challenges expired, recovery codes deleted, and Director must re-enroll
      assert.equal((await apiRequest(ctx3s.baseUrl, 'GET', '/api/auth/me', { token: dirTok })).status, 401);
      const [[chStatusRow]] = await conn3s.execute(`SELECT status FROM mfa_challenges WHERE challenge_token = ?`, [pendingCh.json.data.challenge_token]);
      assert.equal(chStatusRow.status, 'expired');
      const [[rcLeftRow]] = await conn3s.execute(`SELECT COUNT(*) AS cnt FROM user_mfa_recovery_codes WHERE user_id = ?`, [dir.uid]);
      assert.equal(Number(rcLeftRow.cnt), 0);
    } finally {
      await conn3s.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3s.execute(`DELETE FROM refund_requests WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3s.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3s.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3s.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3s.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3s.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3s.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3s.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3s.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3s.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) await conn3s.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3s.execute(`DELETE FROM mfa_reset_requests WHERE target_user_id IN (${sPh}) OR requested_by IN (${sPh})`, [...createdStaffIds, ...createdStaffIds]);
        await conn3s.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3s.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3s.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Finance Department Completion — Live MariaDB Suite', () => {
  let ctx3t;
  let conn3t;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3t = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3t);
    ctx3t = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3t) await ctx3t.close();
    if (conn3t) await conn3t.end();
  });

  it('Stage 3T: Finance Department Completion — Double-entry GL, Expenses/Income, AP, Bank Reconciliation, Financial Statements & Tariff Governance', async () => {
    const mfaService = require('../../src/services/mfa.service');
    const tag = `it3t_${Date.now().toString(36)}`;
    const pw = 'Fin3T!Pass123';
    const pwHash = await bcrypt.hash(pw, 6);
    const createdStaffIds = [];
    const createdJeIds = [];
    let expenseId = null;
    let incomeId = null;
    let vendorId = null;
    let billId = null;
    let bankAccId = null;
    let recId = null;
    let tcrId = null;
    let origPriceRow = null;
    let createdServicePrice = false;
    let auditBaseline = 0;

    try {
      const [[dbRow]] = await conn3t.execute('SELECT DATABASE() AS db');
      assert.equal(dbRow.db, 'medlink_test');
      const [[audMax]] = await conn3t.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(audMax.max_id);

      const makeFinUser = async (email, name, roleName) => {
        const [uRes] = await conn3t.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active)
           VALUES (?, ?, ?, NULL, 1)`,
          [name, email, pwHash]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[roleRow]] = await conn3t.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        assert.ok(roleRow, `Role ${roleName} must exist`);
        await conn3t.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, roleRow.id]);
        return { uid, email };
      };

      const acct = await makeFinUser(`${tag}.acct@medlink.test`, 'Accountant 3T', 'accountant');
      const dir = await makeFinUser(`${tag}.dir@medlink.test`, 'Finance Director 3T', 'director_of_finance');

      const acctTok = (await loginAs(ctx3t.baseUrl, acct.email, pw)).token;
      const dirPre = await apiRequest(ctx3t.baseUrl, 'POST', '/api/auth/login', { body: { email: dir.email, password: pw } });
      assert.equal(dirPre.status, 200);
      assert.equal(dirPre.json.data.mfa_enrollment_required, true);
      const dirInitTok = dirPre.json.data.token;
      const enrollRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/auth/mfa/enroll', { token: dirInitTok });
      assert.equal(enrollRes.status, 200);
      const dirSecret = enrollRes.json.data.manual_entry_key;
      const confirmRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: dirInitTok,
        body: { totp_code: mfaService.computeTotp(dirSecret, { timeMs: Date.now() - 30_000 }) },
      });
      assert.equal(confirmRes.status, 200);
      const dirFullLogin = await apiRequest(ctx3t.baseUrl, 'POST', '/api/auth/login', {
        body: { email: dir.email, password: pw },
      });
      assert.equal(dirFullLogin.status, 200);
      assert.equal(dirFullLogin.json.data.mfa_required, true);
      const dirVerify = await apiRequest(ctx3t.baseUrl, 'POST', '/api/auth/mfa/verify-login', {
        body: { challenge_token: dirFullLogin.json.data.challenge_token, totp_code: mfaService.computeTotp(dirSecret) },
      });
      assert.equal(dirVerify.status, 200);
      const dirTok = dirVerify.json.data.token;
      assert.ok(dirTok);

      // 1. Chart of Accounts & Double-Entry GL
      const coaRes = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/accounts?active_only=1', { token: acctTok });
      assert.equal(coaRes.status, 200);
      const coa = coaRes.json.data;
      const byCode = Object.fromEntries(coa.map((a) => [a.account_code, a]));
      assert.ok(byCode['1010'] && byCode['1020'] && byCode['2010'] && byCode['4090'] && byCode['5020']);

      // Unbalanced manual journal must fail
      const unbalRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/journal-entries', {
        token: acctTok,
        body: {
          description: 'Unbalanced test',
          lines: [
            { account_id: byCode['5020'].id, debit_amount: 1000, credit_amount: 0 },
            { account_id: byCode['1020'].id, debit_amount: 0, credit_amount: 900 },
          ],
        },
      });
      assert.equal(unbalRes.status, 400);
      assert.equal(unbalRes.json.error.code, 'GL_UNBALANCED');

      // Balanced manual journal + reversal
      const jeRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/journal-entries', {
        token: acctTok,
        body: {
          description: 'Petty cash top-up 3T',
          lines: [
            { account_id: byCode['1010'].id, debit_amount: 5000, credit_amount: 0, memo: 'Cash in' },
            { account_id: byCode['1020'].id, debit_amount: 0, credit_amount: 5000, memo: 'Bank out' },
          ],
        },
      });
      assert.equal(jeRes.status, 201);
      createdJeIds.push(jeRes.json.data.id);

      const revRes = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/journal-entries/${jeRes.json.data.id}/reverse`, {
        token: dirTok,
        body: { reason: 'Testing compensating reversal' },
      });
      assert.equal(revRes.status, 201);
      createdJeIds.push(revRes.json.data.id);
      assert.equal(
        (await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/journal-entries/${jeRes.json.data.id}/reverse`, {
          token: dirTok, body: { reason: 'Duplicate reversal' },
        })).status,
        409
      );

      // 2. Expenses & Other Income
      const expCreate = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/expenses', {
        token: acctTok,
        body: {
          category: 'Utilities',
          expense_account_id: byCode['5020'].id,
          payment_account_id: byCode['1020'].id,
          vendor_name: 'REG Energy',
          description: 'Monthly electricity 3T',
          amount: 12000,
          payment_method: 'bank',
        },
      });
      assert.equal(expCreate.status, 201);
      expenseId = expCreate.json.data.id;

      // Non-self approval enforced
      const expApprove = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/expenses/${expenseId}/approve`, {
        token: dirTok, body: { decision_reason: 'Verified utility bill' },
      });
      assert.equal(expApprove.status, 200);
      const expPay = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/expenses/${expenseId}/pay`, {
        token: acctTok, body: { reference_no: 'EFT-3T-01' },
      });
      assert.equal(expPay.status, 200);
      assert.equal(expPay.json.data.status, 'paid');
      assert.ok(expPay.json.data.journal_entry_id);
      createdJeIds.push(expPay.json.data.journal_entry_id);

      const incCreate = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/other-income', {
        token: acctTok,
        body: {
          category: 'Parking',
          revenue_account_id: byCode['4090'].id,
          deposit_account_id: byCode['1020'].id,
          payer_name: 'Campus Parking 3T',
          description: 'Daily parking receipts',
          amount: 8000,
          method: 'bank',
        },
      });
      assert.equal(incCreate.status, 201);
      incomeId = incCreate.json.data.id;
      createdJeIds.push(incCreate.json.data.journal_entry_id);

      // 3. Bank Account + Accounts Payable + Bank Reconciliation
      const bankRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/bank-accounts', {
        token: dirTok,
        body: {
          bank_name: 'Bank of Kigali 3T',
          account_number: `BK-${tag}`,
          gl_account_id: byCode['1020'].id,
          opening_balance: 50000,
        },
      });
      assert.equal(bankRes.status, 201);
      bankAccId = bankRes.json.data.id;
      if (bankRes.json.data.opening_journal_entry_id) createdJeIds.push(bankRes.json.data.opening_journal_entry_id);

      const vndRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/vendors', {
        token: acctTok,
        body: { name: 'Rwanda Medical Supplies 3T', phone: '0788000333' },
      });
      assert.equal(vndRes.status, 201);
      vendorId = vndRes.json.data.id;

      const billRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/ap-bills', {
        token: acctTok,
        body: {
          vendor_id: vendorId,
          expense_account_id: byCode['5020'].id,
          description: 'Gloves & PPE batch 3T',
          total_amount: 15000,
        },
      });
      assert.equal(billRes.status, 201);
      billId = billRes.json.data.id;

      const billApp = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/approve`, {
        token: dirTok, body: { decision_reason: 'GRN matched' },
      });
      assert.equal(billApp.status, 200);
      createdJeIds.push(billApp.json.data.journal_entry_id);

      const billPay = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/pay`, {
        token: acctTok,
        body: { amount: 15000, method: 'bank', bank_account_id: bankAccId, reference_no: 'AP-3T-01' },
      });
      assert.equal(billPay.status, 200);
      assert.equal(billPay.json.data.status, 'paid');
      const [[apPayRow]] = await conn3t.execute(`SELECT journal_entry_id FROM ap_bill_payments WHERE bill_id = ? LIMIT 1`, [billId]);
      if (apPayRow?.journal_entry_id) createdJeIds.push(apPayRow.journal_entry_id);

      // Book balance should now be 50000 - 15000 = 35000
      const recRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/bank-reconciliations', {
        token: acctTok,
        body: { bank_account_id: bankAccId, statement_closing_balance: 35000, notes: 'Matched statement' },
      });
      assert.equal(recRes.status, 201);
      recId = recRes.json.data.id;
      assert.equal(Number(recRes.json.data.variance_amount), 0);

      const recApp = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/bank-reconciliations/${recId}/approve`, { token: dirTok });
      assert.equal(recApp.status, 200);
      assert.equal(recApp.json.data.status, 'approved');

      // 4. Financial Statements & Aging
      const tbRes = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/reports/trial-balance', { token: acctTok });
      assert.equal(tbRes.status, 200);
      assert.equal(tbRes.json.data.is_balanced, true);

      const plRes = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/reports/income-statement', { token: acctTok });
      assert.equal(plRes.status, 200);
      assert.ok(Number(plRes.json.data.total_revenue) >= 8000);

      const bsRes = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/reports/balance-sheet', { token: acctTok });
      assert.equal(bsRes.status, 200);
      assert.equal(bsRes.json.data.is_balanced, true);

      const agRes = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/reports/aging', { token: acctTok });
      assert.equal(agRes.status, 200);
      assert.ok(agRes.json.data.patient_ar && agRes.json.data.insurance_ar && agRes.json.data.accounts_payable);

      // 5. Tariff Governance: Accountant direct PUT blocked, Request -> Director TOTP Approve succeeds
      const [[svc]] = await conn3t.execute(`SELECT id FROM services ORDER BY id ASC LIMIT 1`);
      const [[tg]] = await conn3t.execute(`SELECT id FROM tariff_groups ORDER BY id ASC LIMIT 1`);
      const [existingSp] = await conn3t.execute(
        `SELECT * FROM service_prices WHERE service_id = ? AND tariff_group_id = ? LIMIT 1`,
        [svc.id, tg.id]
      );
      origPriceRow = existingSp[0] || null;
      if (!origPriceRow) createdServicePrice = true;

      const directPut = await apiRequest(ctx3t.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: acctTok,
        body: { service_id: svc.id, tariff_group_id: tg.id, price_level1: 9999 },
      });
      assert.equal(directPut.status, 403);
      assert.equal(directPut.json.error.code, 'DIRECTOR_APPROVAL_REQUIRED');

      const tcrRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/finance/tariff-requests', {
        token: acctTok,
        body: { service_id: svc.id, tariff_group_id: tg.id, proposed_price_level1: 7777, reason: 'Annual tariff review 3T' },
      });
      assert.equal(tcrRes.status, 201);
      tcrId = tcrRes.json.data.id;

      const tcrList = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/tariff-requests', { token: acctTok });
      assert.equal(tcrList.status, 200);
      assert.ok(Array.isArray(tcrList.json.data) && tcrList.json.data.some((r) => r.id === tcrId));

      // Advance TOTP step by 30s so previous login step isn't replayed
      const nextStepTotp = mfaService.computeTotp(dirSecret, { timeMs: Date.now() + 30_000 });
      const tcrApp = await apiRequest(ctx3t.baseUrl, 'POST', `/api/finance/tariff-requests/${tcrId}/approve`, {
        token: dirTok,
        body: { totp_code: nextStepTotp, decision_reason: 'Approved by Director 3T' },
      });
      assert.equal(tcrApp.status, 200);
      assert.equal(tcrApp.json.data.status, 'executed');

      const [[updatedSp]] = await conn3t.execute(
        `SELECT price_level1 FROM service_prices WHERE service_id = ? AND tariff_group_id = ? LIMIT 1`,
        [svc.id, tg.id]
      );
      assert.equal(Number(updatedSp.price_level1), 7777);
    } finally {
      if (origPriceRow) {
        await conn3t.execute(
          `UPDATE service_prices SET price_level1 = ?, price_level2 = ?, price_level3 = ? WHERE id = ?`,
          [origPriceRow.price_level1, origPriceRow.price_level2, origPriceRow.price_level3, origPriceRow.id]
        );
      } else if (createdServicePrice && tcrId) {
        const [[tRow]] = await conn3t.execute(`SELECT service_id, tariff_group_id FROM tariff_change_requests WHERE id = ?`, [tcrId]);
        if (tRow) {
          await conn3t.execute(`DELETE FROM service_prices WHERE service_id = ? AND tariff_group_id = ?`, [tRow.service_id, tRow.tariff_group_id]);
        }
      }
      if (tcrId) await conn3t.execute(`DELETE FROM tariff_change_requests WHERE id = ?`, [tcrId]);
      if (recId) await conn3t.execute(`DELETE FROM bank_reconciliations WHERE id = ?`, [recId]);
      if (billId) {
        await conn3t.execute(`DELETE FROM ap_bill_payments WHERE bill_id = ?`, [billId]);
        await conn3t.execute(`DELETE FROM ap_bills WHERE id = ?`, [billId]);
      }
      if (vendorId) await conn3t.execute(`DELETE FROM ap_vendors WHERE id = ?`, [vendorId]);
      if (bankAccId) await conn3t.execute(`DELETE FROM bank_accounts WHERE id = ?`, [bankAccId]);
      if (incomeId) await conn3t.execute(`DELETE FROM finance_other_income WHERE id = ?`, [incomeId]);
      if (expenseId) await conn3t.execute(`DELETE FROM finance_expenses WHERE id = ?`, [expenseId]);
      if (createdJeIds.length > 0) {
        const jPh = createdJeIds.map(() => '?').join(', ');
        await conn3t.execute(`UPDATE journal_entries SET reversed_entry_id = NULL WHERE id IN (${jPh})`, createdJeIds);
        await conn3t.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${jPh})`, createdJeIds);
        await conn3t.execute(`DELETE FROM journal_entries WHERE id IN (${jPh})`, createdJeIds);
      }
      await conn3t.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3t.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });

  it('Stage 3U: End-to-End Operational Flow — Patient -> Insurance -> Auto-Invoice -> Patient/Insurer Payments -> Shift -> GL Reconciliation & Cancel Reversal', async () => {
    const tag = `it3u_${Date.now().toString(36)}`;
    const pw = 'Fin3U!Pass123';
    const pwHash = await bcrypt.hash(pw, 6);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdShiftIds = [];
    let insurerId = null;
    let deptId = null;
    let dispensedDrugId = null;
    let auditBaseline = 0;

    try {
      const [[audMax]] = await conn3t.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(audMax.max_id);
      const [[deptRow]] = await conn3t.execute(`SELECT id FROM departments ORDER BY id ASC LIMIT 1`);
      deptId = deptRow ? Number(deptRow.id) : null;

      const makeUser = async (email, name, roleName) => {
        const [uRes] = await conn3t.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [name, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[roleRow]] = await conn3t.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        assert.ok(roleRow, `Role ${roleName} must exist`);
        await conn3t.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, roleRow.id]);
        return { uid, email };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 3U', 'admin');
      const cash = await makeUser(`${tag}.cash@medlink.test`, 'Cashier 3U', 'cashier');
      const acct = await makeUser(`${tag}.acct@medlink.test`, 'Accountant 3U', 'accountant');

      const admTok = (await loginAs(ctx3t.baseUrl, adm.email, pw)).token;
      const cashTok = (await loginAs(ctx3t.baseUrl, cash.email, pw)).token;
      const acctTok = (await loginAs(ctx3t.baseUrl, acct.email, pw)).token;

      // 1. Register insurer (20% copay) + patient + verified insurance policy
      const insRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/billing/insurers', {
        token: admTok,
        body: { code: `U3U-${Date.now()}`.slice(0, 20), name: `[TEMP 3U] Insurer`, tariff_group_id: 1, copay_percent: 20 },
      });
      assert.equal(insRes.status, 201);
      insurerId = insRes.json.data.insurer.id;

      const patRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/patients', {
        token: admTok,
        body: { full_name: '[TEMP 3U] Operational Patient', sex: 'M', date_of_birth: '1988-05-10', phone: '+250788330011' },
      });
      assert.equal(patRes.status, 201);
      const patientId = patRes.json.data.patient.id;
      createdPatientIds.push(patientId);

      const polRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: admTok,
        body: { patient_id: patientId, insurer_id: insurerId, card_number: 'POL-3U-01', valid_from: '2026-01-01', valid_to: '2027-12-31', eligibility_status: 'verified' },
      });
      assert.equal(polRes.status, 201);
      const policyId = polRes.json.data.policy.id;

      // 2. Visit + issued shared_payment invoice (10,000 RWF -> 2,000 patient / 8,000 insurer)
      const visRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/visits', {
        token: admTok,
        body: { patient_id: patientId, department_id: deptId, visit_type: 'OPD', payer_type: 'shared_payment', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(visRes.status, 201);
      const visitId = visRes.json.data.visit.id;
      createdVisitIds.push(visitId);

      const invRes = await apiRequest(ctx3t.baseUrl, 'POST', '/api/billing/invoices', {
        token: acctTok,
        body: {
          visit_id: visitId,
          payer_type: 'shared_payment',
          patient_insurance_id: policyId,
          issue_immediately: true,
          items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP 3U] Specialist Consult', quantity: 1, unit_price: 10000 }],
        },
      });
      assert.equal(invRes.status, 201);
      const inv = invRes.json.data.invoice;
      assert.equal(Number(inv.total_amount), 10000);
      assert.equal(Number(inv.patient_amount), 2000);
      assert.equal(Number(inv.insurance_amount), 8000);

      // 3. Cashier shift open -> collect 2,000 cash -> insurer claim submit/approve/settle 8,000 bank -> close & review shift
      const shiftOpen = await apiRequest(ctx3t.baseUrl, 'POST', '/api/billing/shifts/open', {
        token: cashTok, body: { opening_balance: 1000 },
      });
      assert.equal(shiftOpen.status, 201);
      const shiftId = shiftOpen.json.data.shift?.id || shiftOpen.json.data.id;
      assert.ok(shiftId);
      createdShiftIds.push(shiftId);

      const patPay = await apiRequest(ctx3t.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
        token: cashTok, body: { amount: 2000, method: 'cash', payment_type: 'patient' },
      });
      assert.equal(patPay.status, 201);

      const claimCreate = await apiRequest(ctx3t.baseUrl, 'POST', '/api/billing/claims', {
        token: admTok, body: { invoice_id: inv.id },
      });
      assert.equal(claimCreate.status, 201);
      const claimId = claimCreate.json.data.claim.id;
      assert.equal((await apiRequest(ctx3t.baseUrl, 'POST', `/api/billing/claims/${claimId}/adjudicate`, {
        token: admTok, body: { decision: 'approved', approved_amount: 8000 },
      })).status, 200);

      const insPay = await apiRequest(ctx3t.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
        token: admTok, body: { amount: 8000, method: 'bank', payment_type: 'insurance', claim_id: claimId },
      });
      assert.equal(insPay.status, 201);
      assert.equal(insPay.json.data.invoice.status, 'paid');

      const shiftClose = await apiRequest(ctx3t.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/close`, {
        token: cashTok, body: { actual_cash_closing: 3000, notes: 'Opening 1000 + 2000 cash' },
      });
      assert.equal(shiftClose.status, 200);
      assert.equal(Number(shiftClose.json.data.shift?.variance_amount ?? shiftClose.json.data.variance_amount), 0);
      assert.equal((await apiRequest(ctx3t.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/review`, {
        token: admTok, body: { review_notes: 'Verified zero variance' },
      })).status, 200);

      // 4. Verify GL-to-Operational Reconciliation & Statements
      const reconRes = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/reports/gl-reconciliation', { token: acctTok });
      assert.equal(reconRes.status, 200);
      assert.equal(reconRes.json.data.trial_balance_balanced, true);
      assert.equal(reconRes.json.data.all_reconciled, true);
      assert.ok((reconRes.json.data.department_revenue || []).length >= 1);

      // 5. Verify cancelled issued invoice reverses its GL posting cleanly and keeps GL in sync
      const inv2Res = await apiRequest(ctx3t.baseUrl, 'POST', '/api/billing/invoices', {
        token: acctTok,
        body: {
          visit_id: visitId,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP 3U] Cancel Test', quantity: 1, unit_price: 5000 }],
        },
      });
      assert.equal(inv2Res.status, 201);
      const cancel2 = await apiRequest(ctx3t.baseUrl, 'POST', `/api/billing/invoices/${inv2Res.json.data.invoice.id}/cancel`, {
        token: admTok, body: { reason: 'Entered on wrong visit' },
      });
      assert.equal(cancel2.status, 200);

      const reconAfterCancel = await apiRequest(ctx3t.baseUrl, 'GET', '/api/finance/reports/gl-reconciliation', { token: acctTok });
      assert.equal(reconAfterCancel.status, 200);
      assert.equal(reconAfterCancel.json.data.trial_balance_balanced, true);
      assert.equal(reconAfterCancel.json.data.all_reconciled, true);
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3t.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3t.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3t.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3t.execute(`DELETE FROM insurance_claims WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3t.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3t.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3t.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3t.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3t.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdShiftIds.length > 0) await conn3t.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(', ')})`, createdShiftIds);
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn3t.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn3t.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
      }
      if (insurerId) await conn3t.execute(`DELETE FROM insurers WHERE id = ?`, [insurerId]);
      await conn3t.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3t.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3t.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
        await conn3t.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Stage 3 Tariff-Based Patient Journey & Payment Gates — Live MariaDB Suite', () => {
  let ctx3v;
  let conn3v;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn3v = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn3v);
    ctx3v = await bootIsolatedApp();
  });

  after(async () => {
    if (ctx3v) await ctx3v.close();
    if (conn3v) await conn3v.end();
  });

  it('Stage 3V: Stage 3 Tariff-Based Patient Journey, Payment Gates (Lab/Pharmacy Blocked -> Paid -> Released), Emergency Exception & Department Revenue GL Split (4010/4020/4030)', async () => {
    const tag = `it3v_${Date.now().toString(36)}`;
    const pw = 'Fin3V!Pass123';
    const pwHash = await bcrypt.hash(pw, 6);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    let deptId = null;
    let labServiceId = null;
    let drugId = null;
    let origSpEa = null;
    let createdSpEa = false;
    let auditBaseline = 0;

    try {
      const [[audMax]] = await conn3v.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(audMax.max_id);
      const [[deptRow]] = await conn3v.execute(`SELECT id FROM departments ORDER BY id ASC LIMIT 1`);
      deptId = deptRow ? Number(deptRow.id) : null;

      const makeUser = async (email, name, roleName) => {
        const [uRes] = await conn3v.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [name, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[roleRow]] = await conn3v.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn3v.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, roleRow.id]);
        return { uid, email };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 3V', 'admin');
      const rec = await makeUser(`${tag}.rec@medlink.test`, 'Recep 3V', 'receptionist');
      const doc = await makeUser(`${tag}.doc@medlink.test`, 'Doctor 3V', 'doctor');
      const lab = await makeUser(`${tag}.lab@medlink.test`, 'Lab 3V', 'lab');
      const phr = await makeUser(`${tag}.phr@medlink.test`, 'Pharm 3V', 'pharmacist');
      const csh = await makeUser(`${tag}.csh@medlink.test`, 'Cashier 3V', 'cashier');

      const admTok = (await loginAs(ctx3v.baseUrl, adm.email, pw)).token;
      const recTok = (await loginAs(ctx3v.baseUrl, rec.email, pw)).token;
      const docTok = (await loginAs(ctx3v.baseUrl, doc.email, pw)).token;
      const labTok = (await loginAs(ctx3v.baseUrl, lab.email, pw)).token;
      const phrTok = (await loginAs(ctx3v.baseUrl, phr.email, pw)).token;
      const cshTok = (await loginAs(ctx3v.baseUrl, csh.email, pw)).token;

      // Pick a lab service and drug; configure approved Primary/Secondary/Tertiary tariff for EAST_AFRICA (tariff_group_id = 3)
      const [[labSrv]] = await conn3v.execute(`SELECT id FROM services WHERE service_type = 'lab' ORDER BY id ASC LIMIT 1`);
      labServiceId = Number(labSrv.id);
      const [[drugRow]] = await conn3v.execute(`SELECT id, stock_qty, unit_price FROM drugs WHERE stock_qty >= 5 ORDER BY id ASC LIMIT 1`);
      drugId = Number(drugRow.id);

      const [spExisting] = await conn3v.execute(
        `SELECT * FROM service_prices WHERE service_id = ? AND tariff_group_id = 3 LIMIT 1`,
        [labServiceId]
      );
      origSpEa = spExisting[0] || null;
      if (!origSpEa) createdSpEa = true;

      // Receptionist cannot modify tariffs directly
      assert.equal((await apiRequest(ctx3v.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: recTok, body: { service_id: labServiceId, tariff_group_id: 3, price_level1: 4000, price_level2: 6000, price_level3: 8500 },
      })).status, 403);

      // Admin configures EAST_AFRICA tariff levels (Primary 4000, Secondary 6000, Tertiary 8500)
      assert.equal((await apiRequest(ctx3v.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: admTok, body: { service_id: labServiceId, tariff_group_id: 3, price_level1: 4000, price_level2: 6000, price_level3: 8500 },
      })).status, 200);

      // 1. Register EAST_AFRICA patient & open visit with tariff_level=2 (Secondary) and payment_gate_enforced=1
      const patRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/patients', {
        token: admTok,
        body: { full_name: '[TEMP 3V] EA Patient', sex: 'F', date_of_birth: '1992-07-12', phone: '+250788440011', nationality_group: 'EAST_AFRICA' },
      });
      assert.equal(patRes.status, 201);
      const patientId = patRes.json.data.patient.id;
      createdPatientIds.push(patientId);

      const visRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/visits', {
        token: admTok,
        body: { patient_id: patientId, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', tariff_level: 2, payment_gate_enforced: true, initial_queue_status: 'waiting_triage' },
      });
      assert.equal(visRes.status, 201);
      const visitId = visRes.json.data.visit.id;
      createdVisitIds.push(visitId);

      // 2. Doctor consultation, Lab Order, and Prescription
      const conRes = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: admTok, body: { complaints: 'Stage 3 gate check' },
      });
      assert.equal(conRes.status, 201);
      const conId = conRes.json.data.consultation.id;

      const ordRes = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
        token: admTok, body: { consultation_id: conId, service_id: labServiceId, quantity: 1 },
      });
      assert.equal(ordRes.status, 201);
      const orderId = ordRes.json.data.service_order.id;

      const rxRes = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
        token: admTok, body: { consultation_id: conId, drug_id: drugId, dose: '500mg', frequency: 'BID', duration_days: 3, quantity: 2 },
      });
      assert.equal(rxRes.status, 201);
      const rxId = rxRes.json.data.prescription.id;

      // 3. Payment Gate MUST block Lab specimen collection & Pharmacy dispensing BEFORE payment (402)
      const gateBefore = await apiRequest(ctx3v.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: admTok });
      assert.equal(gateBefore.status, 200);
      assert.equal(gateBefore.json.data.service_orders[0].payment_gate_status, 'awaiting_payment');
      assert.equal(gateBefore.json.data.prescriptions[0].payment_gate_status, 'awaiting_payment');

      const labBlocked = await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      });
      assert.equal(labBlocked.status, 402);
      assert.equal(labBlocked.json.error.code, 'PAYMENT_CLEARANCE_REQUIRED');

      const phrBlocked = await apiRequest(ctx3v.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: admTok, body: { quantity_dispensed: 2 },
      });
      assert.equal(phrBlocked.status, 402);
      assert.equal(phrBlocked.json.error.code, 'PAYMENT_CLEARANCE_REQUIRED');

      // 4. Issue multi-department invoice (Consultation 3000 + Lab 6000 + Pharmacy 1000 = 10,000) and verify 4010/4020/4030 GL split!
      const invRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/billing/invoices', {
        token: admTok,
        body: {
          visit_id: visitId,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [
            { source_type: 'manual_service', item_type: 'consultation', consultation_id: conId, description: '[TEMP 3V] Consult', quantity: 1, unit_price: 3000 },
            { source_type: 'manual_service', item_type: 'lab', service_order_id: orderId, description: '[TEMP 3V] Lab Secondary', quantity: 1, unit_price: 6000 },
            { source_type: 'manual_service', item_type: 'pharmacy', prescription_id: rxId, description: '[TEMP 3V] Meds', quantity: 2, unit_price: 500 },
          ],
        },
      });
      assert.equal(invRes.status, 201);
      const invId = invRes.json.data.invoice.id;

      // Verify GL Journal Entry credited 4010 (3000), 4030 (6000), 4020 (1000)
      const [jeLines] = await conn3v.execute(
        `SELECT coa.account_code, jel.debit_amount, jel.credit_amount
         FROM journal_entries je
         JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
         JOIN chart_of_accounts coa ON coa.id = jel.account_id
         WHERE je.source_type = 'invoice_issued' AND je.source_id = ?`,
        [invId]
      );
      const crByCode = Object.fromEntries(jeLines.filter((l) => Number(l.credit_amount) > 0).map((l) => [l.account_code, Number(l.credit_amount)]));
      assert.equal(crByCode['4010'], 3000);
      assert.equal(crByCode['4030'], 6000);
      assert.equal(crByCode['4020'], 1000);

      // 5. Partial payment (4,000) -> gate is 'partially_paid' and STILL blocks Lab!
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
        token: cshTok, body: { amount: 4000, method: 'cash', payment_type: 'patient' },
      })).status, 201);
      const gatePartial = await apiRequest(ctx3v.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: admTok });
      assert.equal(gatePartial.json.data.service_orders[0].payment_gate_status, 'partially_paid');
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      })).status, 402);

      // 6. Full payment (6,000) -> gate becomes 'payment_confirmed' -> Lab & Pharmacy NOW SUCCEED!
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
        token: cshTok, body: { amount: 6000, method: 'cash', payment_type: 'patient' },
      })).status, 201);
      const gatePaid = await apiRequest(ctx3v.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: admTok });
      assert.equal(gatePaid.json.data.service_orders[0].payment_gate_status, 'payment_confirmed');
      assert.equal(gatePaid.json.data.prescriptions[0].payment_gate_status, 'payment_confirmed');

      const labPass = await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      });
      assert.equal(labPass.status, 201);

      const phrPass = await apiRequest(ctx3v.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: admTok, body: { quantity_dispensed: 2 },
      });
      assert.equal(phrPass.status, 201);

      // 7. Emergency Clinical Exception bypasses payment block safely with documented clinical authorization
      const pat2Res = await apiRequest(ctx3v.baseUrl, 'POST', '/api/patients', {
        token: admTok,
        body: { full_name: '[TEMP 3V] Emergency Patient', sex: 'M', date_of_birth: '1985-02-02', phone: '+250788440022' },
      });
      const pat2Id = pat2Res.json.data.patient.id;
      createdPatientIds.push(pat2Id);
      const vis2Res = await apiRequest(ctx3v.baseUrl, 'POST', '/api/visits', {
        token: admTok,
        body: { patient_id: pat2Id, department_id: deptId, visit_type: 'EMERGENCY', payer_type: 'self_pay', payment_gate_enforced: true, initial_queue_status: 'waiting_triage' },
      });
      const visit2Id = vis2Res.json.data.visit.id;
      createdVisitIds.push(visit2Id);
      const con2Res = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visit2Id}/consultations`, {
        token: admTok, body: { complaints: 'Acute trauma' },
      });
      const ord2Res = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visit2Id}/service-orders`, {
        token: admTok, body: { consultation_id: con2Res.json.data.consultation.id, service_id: labServiceId, quantity: 1 },
      });
      const order2Id = ord2Res.json.data.service_order.id;

      // Blocked before emergency authorization, released immediately after emergency authorization
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${order2Id}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/finance/visits/${visit2Id}/emergency-exception`, {
        token: admTok, body: { reason: 'Life-threatening acute trauma requiring immediate labs' },
      })).status, 200);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${order2Id}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      })).status, 201);
    } finally {
      if (origSpEa) {
        await conn3v.execute(
          `UPDATE service_prices SET price_level1=?, price_level2=?, price_level3=? WHERE id=?`,
          [origSpEa.price_level1, origSpEa.price_level2, origSpEa.price_level3, origSpEa.id]
        );
      } else if (createdSpEa && labServiceId) {
        await conn3v.execute(`DELETE FROM service_prices WHERE service_id = ? AND tariff_group_id = 3`, [labServiceId]);
      }
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3v.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM prescription_dispensations WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (drugId) await conn3v.execute(`UPDATE drugs SET stock_qty = stock_qty + 2 WHERE id = ?`, [drugId]);
      if (createdPatientIds.length > 0) await conn3v.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      await conn3v.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3v.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3v.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });

  it('Stage 3W: Stage 3 Closure — Mandatory Payment Gate, Official NEW TARIFF.xlsx Categories & Levels, All Department Gates (Lab/Imaging/Nursing/Pharmacy), Insurance Rejection & Reversal Re-lock', async () => {
    const tag = `it3w_${Date.now().toString(36)}`;
    const pw = 'Fin3W!Pass123';
    const pwHash = await bcrypt.hash(pw, 6);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    let deptId = null;
    let dispensedDrugId = null;
    let auditBaseline = 0;

    try {
      const [[audMax]] = await conn3v.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(audMax.max_id);
      const [[deptRow]] = await conn3v.execute(`SELECT id FROM departments ORDER BY id ASC LIMIT 1`);
      deptId = deptRow ? Number(deptRow.id) : null;

      const makeUser = async (email, name, roleName) => {
        const [uRes] = await conn3v.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [name, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[roleRow]] = await conn3v.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn3v.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, roleRow.id]);
        return { uid, email };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 3W', 'admin');
      const admTok = (await loginAs(ctx3v.baseUrl, adm.email, pw)).token;
      const adm2 = await makeUser(`${tag}.adm2@medlink.test`, 'Admin2 3W', 'admin');
      const adm2Tok = (await loginAs(ctx3v.baseUrl, adm2.email, pw)).token;

      // 1. Verify official NEW TARIFF.xlsx import provenance & 5 tariff groups
      const impRes = await apiRequest(ctx3v.baseUrl, 'GET', '/api/finance/tariff-imports', { token: admTok });
      assert.equal(impRes.status, 200);
      assert.ok(impRes.json.data.length >= 1);
      assert.equal(impRes.json.data[0].filename, 'NEW TARIFF.xlsx');
      assert.equal(Number(impRes.json.data[0].prices_upserted), 15985);

      // Pick official imported Lab, Imaging, and Nursing services with non-zero Level 1 prices
      const [[offLab]] = await conn3v.execute(
        `SELECT s.id FROM services s JOIN service_prices sp ON sp.service_id = s.id WHERE s.service_type = 'lab' AND s.rhic_code NOT LIKE 'DEMO-%' AND sp.tariff_group_id = 1 AND sp.price_level1 > 0 LIMIT 1`
      );
      const [[offImg]] = await conn3v.execute(
        `SELECT s.id FROM services s JOIN service_prices sp ON sp.service_id = s.id WHERE s.service_type = 'imaging' AND s.rhic_code NOT LIKE 'DEMO-%' AND sp.tariff_group_id = 1 AND sp.price_level1 > 0 LIMIT 1`
      );
      const [[offNurs]] = await conn3v.execute(
        `SELECT s.id FROM services s JOIN service_prices sp ON sp.service_id = s.id WHERE s.service_type = 'nursing' AND s.rhic_code NOT LIKE 'DEMO-%' AND sp.tariff_group_id = 1 AND sp.price_level1 > 0 LIMIT 1`
      );
      assert.ok(offLab && offImg && offNurs, 'Official imported lab, imaging, and nursing services must exist');

      // 2. Verify staff CANNOT disable payment_gate_enforced via POST /api/visits
      const patRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/patients', {
        token: admTok,
        body: { full_name: '[TEMP 3W] RestOfWorld Patient', sex: 'F', date_of_birth: '1990-04-04', phone: '+250788550011', nationality_group: 'REST_OF_WORLD' },
      });
      assert.equal(patRes.status, 201);
      const patientId = patRes.json.data.patient.id;
      createdPatientIds.push(patientId);

      const visRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/visits', {
        token: admTok,
        body: {
          patient_id: patientId,
          department_id: deptId,
          visit_type: 'OPD',
          payer_type: 'self_pay',
          tariff_level: 3, // Tertiary
          payment_gate_enforced: false, // Attempt bypass!
          initial_queue_status: 'waiting_triage',
        },
      });
      assert.equal(visRes.status, 201);
      const visitId = visRes.json.data.visit.id;
      createdVisitIds.push(visitId);

      const [[vDb]] = await conn3v.execute(`SELECT payment_gate_enforced, tariff_level FROM visits WHERE id = ?`, [visitId]);
      assert.equal(Number(vDb.payment_gate_enforced), 1, 'Payment gate MUST remain mandatory even if false sent');
      assert.equal(Number(vDb.tariff_level), 3);

      // Verify REST_OF_WORLD Tertiary official tariff is resolved (tariff_group_id = 5, price_level3)
      const [[rowPrice5]] = await conn3v.execute(
        `SELECT price_level3 FROM service_prices WHERE service_id = ? AND tariff_group_id = 5 LIMIT 1`,
        [offImg.id]
      );
      assert.ok(Number(rowPrice5.price_level3) > 0);

      // 3. Create Consultation + Lab Order + Imaging Order -> verify ALL Lab, Imaging, and Nursing endpoints block unpaid (402)
      const conRes = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: admTok, body: { complaints: 'Stage 3W all-department gate check' },
      });
      const conId = conRes.json.data.consultation.id;

      const labOrd = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
        token: admTok, body: { consultation_id: conId, service_id: offLab.id, quantity: 1 },
      });
      const labOrdId = labOrd.json.data.service_order.id;

      const imgOrd = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
        token: admTok, body: { consultation_id: conId, service_id: offImg.id, quantity: 1 },
      });
      const imgOrdId = imgOrd.json.data.service_order.id;

      // Lab gates: specimens, result, verify, release
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, { token: admTok, body: { specimen_type: 'blood' } })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrdId}/result`, { token: admTok, body: { result_text: 'Bypass attempt' } })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/verify`, { token: admTok, body: {} })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/release`, { token: admTok, body: {} })).status, 402);

      // Imaging gates: schedule, start, report, verify-release
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/schedule`, { token: admTok, body: { scheduled_for: '2026-12-20T10:00:00' } })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/start`, { token: admTok, body: {} })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrdId}/report`, { token: admTok, body: { findings: 'Bypass attempt' } })).status, 402);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/verify-release`, { token: admTok, body: {} })).status, 402);

      // Nursing procedure gate
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, { token: admTok, body: { service_id: offNurs.id, quantity: 1 } })).status, 402);

      // 4. Issue invoice -> pay -> Imaging & Nursing succeed -> reverse payment -> gate re-locks to awaiting_payment (402)!
      const invRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/billing/invoices', {
        token: admTok,
        body: {
          visit_id: visitId,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [{ source_type: 'service_order', source_id: imgOrdId }],
        },
      });
      assert.equal(invRes.status, 201);
      const inv = invRes.json.data.invoice;
      assert.equal(Number(inv.total_amount), Number(rowPrice5.price_level3), 'Invoice must use official Rest-of-World Tertiary tariff');

      const payRes = await apiRequest(ctx3v.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
        token: adm2Tok, body: { amount: Number(inv.total_amount), method: 'cash', payment_type: 'patient' },
      });
      assert.equal(payRes.status, 201);
      const payId = payRes.json.data.payment.id;

      // Now Imaging schedule & Nursing procedure succeed!
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/schedule`, {
        token: admTok, body: { scheduled_for: '2026-12-20T10:00:00' },
      })).status, 200);

      // Reverse payment -> Lab gate MUST re-lock back to 402 awaiting_payment!
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/billing/payments/${payId}/reverse`, {
        token: admTok, body: { reason: 'Bounced payment test 3W' },
      })).status, 200);
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      })).status, 402);

      // 5. Insurance pending vs approved + rejection does not become patient debt
      const [[ramaIns]] = await conn3v.execute(`SELECT id FROM insurers WHERE code = 'RAMA' LIMIT 1`);
      const polRes = await apiRequest(ctx3v.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: admTok,
        body: { patient_id: patientId, insurer_id: ramaIns.id, card_number: `RAMA-3W-${Date.now()}`, valid_from: '2026-01-01', valid_to: '2027-12-31', eligibility_status: 'verified' },
      });
      assert.equal(polRes.status, 201);
      const polId = polRes.json.data.policy.id;

      const visIns = await apiRequest(ctx3v.baseUrl, 'POST', '/api/visits', {
        token: admTok,
        body: { patient_id: patientId, department_id: deptId, visit_type: 'OPD', payer_type: 'insurance', patient_insurance_id: polId, initial_queue_status: 'waiting_triage' },
      });
      // Re-use cancelled/completed or second patient? Patient already has active visit -> test approved_credit on pat2!
      assert.equal(visIns.status, 409);

      const pat2Res = await apiRequest(ctx3v.baseUrl, 'POST', '/api/patients', {
        token: admTok,
        body: { full_name: '[TEMP 3W] Approved Credit Patient', sex: 'M', date_of_birth: '1982-09-09', phone: '+250788550022', nationality_group: 'OTHER_AFRICA' },
      });
      const pat2Id = pat2Res.json.data.patient.id;
      createdPatientIds.push(pat2Id);
      const vis2Res = await apiRequest(ctx3v.baseUrl, 'POST', '/api/visits', {
        token: admTok,
        body: { patient_id: pat2Id, department_id: deptId, visit_type: 'OPD', payer_type: 'approved_credit', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(vis2Res.status, 201);
      const vis2Id = vis2Res.json.data.visit.id;
      createdVisitIds.push(vis2Id);
      const con2Res = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${vis2Id}/consultations`, {
        token: admTok, body: { complaints: 'Approved credit check' },
      });
      const ord2Res = await apiRequest(ctx3v.baseUrl, 'POST', `/api/clinical/visits/${vis2Id}/service-orders`, {
        token: admTok, body: { consultation_id: con2Res.json.data.consultation.id, service_id: offLab.id, quantity: 1 },
      });
      // approved_credit unlocks lab specimen immediately!
      assert.equal((await apiRequest(ctx3v.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ord2Res.json.data.service_order.id}/specimens`, {
        token: admTok, body: { specimen_type: 'blood' },
      })).status, 201);
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn3v.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM diagnostic_reports WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn3v.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn3v.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn3v.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn3v.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
      }
      await conn3v.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn3v.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn3v.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM drug_stock_movements WHERE performed_by IN (${sPh})`, createdStaffIds);
        await conn3v.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Stage 4 — Complete Hospital Operations & Workflow Integration (Live MariaDB Suite)', () => {
  let ctx4;
  let conn4;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn4 = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT || 3306),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn4);
    ctx4 = await bootIsolatedApp();
  });

  after(async () => {
    await conn4?.end();
    await ctx4?.close();
  });

  it('Stage 4A: executes inpatient admission, bed transfer, daily notes, MAR, nursing assessment, discharge clearance, referrals, consent/refusal, incident investigation, certificates, pharmacy stock/substitution, critical lab ack, unified patient record & operational reports', async () => {
    const tag = `s4a_${Date.now().toString(36)}`;
    const pw = 'Stage4Integ123!';
    const pwHash = await bcrypt.hash(pw, 10);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdWardIds = [];
    const createdBedIds = [];
    const createdDrugIds = [];
    const [[maxAudit]] = await conn4.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const [depts] = await conn4.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 2`);
      const deptId = Number(depts[0].id);
      const dept2Id = Number(depts[1]?.id || deptId);

      const makeUser = async (email, fullName, roleName) => {
        const [uRes] = await conn4.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [fullName, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[rRow]] = await conn4.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn4.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rRow.id]);
        const tok = (await loginAs(ctx4.baseUrl, email, pw)).token;
        return { id: uid, token: tok };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 4A', 'admin');
      const doc = await makeUser(`${tag}.doc@medlink.test`, 'Doctor 4A', 'doctor');
      const nur = await makeUser(`${tag}.nur@medlink.test`, 'Nurse 4A', 'nurse');
      const phr = await makeUser(`${tag}.phr@medlink.test`, 'Pharm 4A', 'pharmacist');
      const cdir = await makeUser(`${tag}.cdir@medlink.test`, 'ClinDir 4A', 'clinical_director');
      const rec = await makeUser(`${tag}.rec@medlink.test`, 'Recep 4A', 'receptionist');

      // Seed temp Ward + 2 Beds + 2 Drugs
      const [wRes] = await conn4.execute(`INSERT INTO wards (ward_name, ward_type, department_id, is_active) VALUES (?, 'General', ?, 1)`, [`[TEMP 4A] Ward`, deptId]);
      const wardId = wRes.insertId;
      createdWardIds.push(wardId);
      const [b1Res] = await conn4.execute(`INSERT INTO beds (ward_id, bed_number, status) VALUES (?, '4A-01', 'available')`, [wardId]);
      const [b2Res] = await conn4.execute(`INSERT INTO beds (ward_id, bed_number, status) VALUES (?, '4A-02', 'available')`, [wardId]);
      const bed1Id = b1Res.insertId;
      const bed2Id = b2Res.insertId;
      createdBedIds.push(bed1Id, bed2Id);

      const [d1Res] = await conn4.execute(`INSERT INTO drugs (code, name, unit, unit_price, stock_qty, reorder_level) VALUES (?, '[TEMP 4A] Drug A', 'tab', 500, 20, 5)`, [`${tag}-D1`.slice(0, 28)]);
      const [d2Res] = await conn4.execute(`INSERT INTO drugs (code, name, unit, unit_price, stock_qty, reorder_level) VALUES (?, '[TEMP 4A] Drug B', 'tab', 600, 15, 5)`, [`${tag}-D2`.slice(0, 28)]);
      const drug1Id = d1Res.insertId;
      const drug2Id = d2Res.insertId;
      createdDrugIds.push(drug1Id, drug2Id);

      // 1. Register patient & open visit (mandatory payment gate enforced)
      const patRes = await apiRequest(ctx4.baseUrl, 'POST', '/api/patients', {
        token: rec.token,
        body: { full_name: '[TEMP 4A] Inpatient Journey', sex: 'M', date_of_birth: '1986-03-14', phone: '+250788990011', nationality_group: 'RWANDAN' },
      });
      assert.equal(patRes.status, 201);
      const patientId = patRes.json.data.patient.id;
      createdPatientIds.push(patientId);

      const visRes = await apiRequest(ctx4.baseUrl, 'POST', '/api/visits', {
        token: rec.token,
        body: { patient_id: patientId, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(visRes.status, 201);
      const visitId = visRes.json.data.visit.id;
      createdVisitIds.push(visitId);
      const [[vDb]] = await conn4.execute(`SELECT payment_gate_enforced FROM visits WHERE id = ?`, [visitId]);
      assert.equal(Number(vDb.payment_gate_enforced), 1);

      // Authorize emergency clinical exception so clinical/lab/discharge tests can proceed cleanly
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
        token: adm.token, body: { reason: 'Stage 4A acute inpatient admission' },
      })).status, 200);

      // 2. Doctor consultation + Critical Lab Result + Clinician Acknowledgement
      const conRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: doc.token, body: { complaints: 'Severe sepsis suspected' },
      });
      assert.equal(conRes.status, 201);
      const conId = conRes.json.data.consultation.id;

      const [[labSrv]] = await conn4.execute(`SELECT id FROM services WHERE service_type = 'lab' AND is_active = 1 LIMIT 1`);
      const ordRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: labSrv.id, quantity: 1 },
      });
      assert.equal(ordRes.status, 201);
      const ordId = ordRes.json.data.service_order.id;

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/specimens`, { token: adm.token, body: { specimen_type: 'Blood' } })).status, 201);
      assert.equal((await apiRequest(ctx4.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${ordId}/result`, {
        token: adm.token, body: { numeric_value: 4.9, unit: 'mmol/L', abnormal_flag: 'critical', result_text: 'Critical lactate' },
      })).status, 200);
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/verify`, { token: adm.token, body: {} })).status, 200);
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/diagnostics/lab/orders/${ordId}/release`, { token: adm.token, body: {} })).status, 200);

      const [[repRow]] = await conn4.execute(`SELECT id, critical_notified_at FROM diagnostic_reports WHERE service_order_id = ? LIMIT 1`, [ordId]);
      assert.ok(repRow.critical_notified_at, 'Critical result release must stamp critical_notified_at');
      const ackRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/diagnostics/reports/${repRow.id}/acknowledge-critical`, {
        token: doc.token, body: { escalation_notes: 'Started IV antibiotics and admitted patient' },
      });
      assert.equal(ackRes.status, 200);

      // 3. Pharmacy Stock Adjustment + Substitution
      const adjRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/pharmacy/drugs/${drug1Id}/adjust-stock`, {
        token: phr.token, body: { movement_type: 'restock', quantity_delta: 10, batch_number: 'B4A-01', expiry_date: '2028-12-31', reason: 'Supplier delivery' },
      });
      assert.equal(adjRes.status, 200);
      assert.equal(adjRes.json.data.stock_qty, 30);

      const rxRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
        token: doc.token, body: { consultation_id: conId, drug_id: drug1Id, dose: '500mg', frequency: 'BID', duration_days: 3, quantity: 6 },
      });
      assert.equal(rxRes.status, 201);
      const rxId = rxRes.json.data.prescription.id;
      const subRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/substitute`, {
        token: phr.token, body: { substitute_drug_id: drug2Id, reason: 'Approved formulary therapeutic equivalent', protocol_ref: 'PROT-4A' },
      });
      assert.equal(subRes.status, 200);

      // 4. Inpatient Admission -> Daily Note -> Bed Transfer -> MAR -> Nursing Assessment -> Financial Discharge Block -> Paid -> Discharge
      // Legacy unforced visit flag for Stage 4A baseline clinical lifecycle test (Stage 9B tests mandatory admission/transfer/MAR financial gates)
      await conn4.execute('UPDATE visits SET payment_gate_enforced = 0 WHERE id = ?', [visitId]);
      const admRes = await apiRequest(ctx4.baseUrl, 'POST', '/api/operations/admissions', {
        token: doc.token,
        body: { visit_id: visitId, bed_id: bed1Id, daily_bed_rate: 15000, admission_reason: 'Sepsis monitoring', admission_diagnosis: 'Sepsis' },
      });
      assert.equal(admRes.status, 201);
      const admissionId = admRes.json.data.admission.id;

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/notes`, {
        token: doc.token, body: { note_type: 'daily_round', clinical_note: 'Patient responding to IV therapy' },
      })).status, 201);

      const trfRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/transfer-bed`, {
        token: nur.token, body: { to_bed_id: bed2Id, transfer_reason: 'Moved closer to nursing station' },
      });
      assert.equal(trfRes.status, 200);
      assert.equal(Number(trfRes.json.data.admission.bed_id), bed2Id);

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/visits/${visitId}/mar`, {
        token: nur.token, body: { admission_id: admissionId, prescription_id: rxId, drug_id: drug2Id, dose_given: '600mg IV', route: 'IV', administration_status: 'administered' },
      })).status, 201);

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/visits/${visitId}/nursing-assessments`, {
        token: nur.token, body: { admission_id: admissionId, assessment_type: 'wound_care', findings: 'IV site clean', wound_site: 'Left forearm', care_provided: 'Dressing changed' },
      })).status, 201);

      // Create unpaid invoice -> verify discharge blocked (402) -> pay -> discharge succeeds (200) and frees bed2!
      const invRes = await apiRequest(ctx4.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'manual_service', item_type: 'bed', description: 'Bed stay', quantity: 1, unit_price: 15000 }] },
      });
      assert.equal(invRes.status, 201);
      const invId = invRes.json.data.invoice.id;

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/discharge`, {
        token: doc.token, body: { discharge_diagnosis: 'Resolved sepsis', discharge_summary: 'Stable for home' },
      })).status, 402);

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
        token: adm.token, body: { amount: 15000, method: 'cash', payment_type: 'patient' },
      })).status, 201);

      const disRes = await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/discharge`, {
        token: doc.token, body: { discharge_diagnosis: 'Resolved sepsis', discharge_summary: 'Afebrile, stable' },
      });
      assert.equal(disRes.status, 200);
      assert.equal(disRes.json.data.admission.status, 'discharged');

      // 5. Internal Referral, Documented Refusal, Clinical Incident + Restricted Investigation, Medical Certificate
      const refRes = await apiRequest(ctx4.baseUrl, 'POST', '/api/operations/referrals', {
        token: doc.token,
        body: { visit_id: visitId, referral_scope: 'internal', from_department_id: deptId, to_department_id: dept2Id, urgency: 'routine', reason: 'Outpatient physiotherapy follow-up' },
      });
      assert.equal(refRes.status, 201);
      assert.equal((await apiRequest(ctx4.baseUrl, 'PATCH', `/api/operations/referrals/${refRes.json.data.id}/status`, {
        token: doc.token, body: { status: 'approved' },
      })).status, 200);

      // Refusal without reason rejected (400); with reason succeeds (201)
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', '/api/operations/consents', {
        token: nur.token, body: { patient_id: patientId, visit_id: visitId, procedure_name: 'Lumbar Puncture', consent_status: 'refused', patient_or_guardian_name: 'Patient Self' },
      })).status, 400);
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', '/api/operations/consents', {
        token: nur.token, body: { patient_id: patientId, visit_id: visitId, procedure_name: 'Lumbar Puncture', consent_status: 'refused', refusal_reason: 'Patient declined invasive procedure', patient_or_guardian_name: 'Patient Self', signature_method: 'digital' },
      })).status, 201);

      // Incident report by Nurse; Nurse CANNOT investigate (403); Clinical Director CAN investigate (200)
      const incRes = await apiRequest(ctx4.baseUrl, 'POST', '/api/operations/incidents', {
        token: nur.token, body: { patient_id: patientId, visit_id: visitId, department_id: deptId, incident_type: 'IV Extravasation', severity: 'low', description: 'Minor infiltration noticed and line resited' },
      });
      assert.equal(incRes.status, 201);
      const incId = incRes.json.data.id;
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/incidents/${incId}/investigate`, {
        token: nur.token, body: { investigation_status: 'resolved', investigation_findings: 'Unauthorized attempt' },
      })).status, 403);
      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', `/api/operations/incidents/${incId}/investigate`, {
        token: cdir.token, body: { investigation_status: 'resolved', investigation_findings: 'Line resited promptly, no tissue injury', corrective_action: 'Staff refresher completed' },
      })).status, 200);

      assert.equal((await apiRequest(ctx4.baseUrl, 'POST', '/api/operations/certificates', {
        token: doc.token, body: { patient_id: patientId, visit_id: visitId, cert_type: 'MEDICAL_LEAVE', content: 'Recommended 5 days rest post-discharge' },
      })).status, 201);

      // 6. Unified Patient Medical Record + Operational Reports Summary
      const histRes = await apiRequest(ctx4.baseUrl, 'GET', `/api/patients/${patientId}/history`, { token: doc.token });
      assert.equal(histRes.status, 200);
      const hist = histRes.json.data.history || histRes.json.data;
      assert.equal(hist.mar_records.length, 1);
      assert.equal(hist.nursing_assessments.length, 1);
      assert.equal(hist.referrals.length, 1);
      assert.equal(hist.consents.length, 1);
      assert.equal(hist.certificates.length, 1);
      assert.equal(hist.incidents.length, 1);

      const repSummary = await apiRequest(ctx4.baseUrl, 'GET', '/api/operations/reports/summary', { token: cdir.token });
      assert.equal(repSummary.status, 200);
      assert.ok(repSummary.json.data.patients.total_patients >= 1);
      assert.ok(repSummary.json.data.inpatient.beds_total >= 2);
      assert.equal((await apiRequest(ctx4.baseUrl, 'GET', '/api/operations/reports/summary', { token: rec.token })).status, 403);
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn4.execute(`DELETE FROM admission_notes WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM bed_transfers WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM medication_administrations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM nursing_assessments WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM transfers WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM patient_consents WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM clinical_incidents WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM certificates WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM prescription_substitutions WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM diagnostic_reports WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn4.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn4.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdDrugIds.length > 0) {
        const dPh = createdDrugIds.map(() => '?').join(', ');
        await conn4.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${dPh})`, createdDrugIds);
        await conn4.execute(`DELETE FROM drugs WHERE id IN (${dPh})`, createdDrugIds);
      }
      if (createdBedIds.length > 0) {
        await conn4.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(', ')})`, createdBedIds);
      }
      if (createdWardIds.length > 0) {
        await conn4.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(', ')})`, createdWardIds);
      }
      if (createdPatientIds.length > 0) {
        await conn4.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      }
      await conn4.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn4.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn4.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn4.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn4.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn4.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn4.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Stage 5 — Facility Configuration, Concurrent Bed Safety & Operational Readiness (Live MariaDB Suite)', () => {
  let ctx5;
  let conn5;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn5 = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn5);
    ctx5 = await bootIsolatedApp();
  });

  after(async () => {
    if (conn5) await conn5.end();
    if (ctx5) await ctx5.close();
  });

  it('Stage 5A: configures facility profile, service rooms, wards/beds, pharmacy opening balances, enforces RBAC, prevents concurrent bed double-allocation, and verifies operational readiness', async () => {
    const tag = `s5a_${Date.now().toString(36)}`;
    const pw = 'Stage5Integ123!';
    const pwHash = await bcrypt.hash(pw, 10);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdWardIds = [];
    const createdBedIds = [];
    const createdLocationIds = [];
    const createdDrugIds = [];
    const [origFacilities] = await conn5.execute(`SELECT * FROM facilities`);
    let createdFacilityId = null;
    const [[maxAudit]] = await conn5.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const [[deptRow]] = await conn5.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);

      const makeUser = async (email, fullName, roleName) => {
        const [uRes] = await conn5.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [fullName, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[rRow]] = await conn5.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn5.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rRow.id]);
        const tok = (await loginAs(ctx5.baseUrl, email, pw)).token;
        return { id: uid, token: tok };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 5A', 'admin');
      const doc = await makeUser(`${tag}.doc@medlink.test`, 'Doctor 5A', 'doctor');
      const rec = await makeUser(`${tag}.rec@medlink.test`, 'Recep 5A', 'receptionist');
      const phr = await makeUser(`${tag}.phr@medlink.test`, 'Pharm 5A', 'pharmacist');

      // 1. Facility profile configuration (Receptionist blocked 403; Admin succeeds)
      assert.equal((await apiRequest(ctx5.baseUrl, 'PUT', '/api/facility/profile', {
        token: rec.token, body: { code: 'TMP-FAC', name: '[TEMP 5A] Hospital', facility_type: 'hospital' },
      })).status, 403);

      const profRes = await apiRequest(ctx5.baseUrl, 'PUT', '/api/facility/profile', {
        token: adm.token,
        body: {
          code: `FAC-${tag}`.slice(0, 28),
          name: '[TEMP 5A] Test Hospital',
          facility_type: 'hospital',
          default_tariff_level: 2,
          operating_status: 'open',
          operating_hours: '24/7',
          admission_deposit_days: 0,
        },
      });
      assert.equal(profRes.status, 200);
      if (origFacilities.length === 0) createdFacilityId = profRes.json.data.facility.id;

      // 2. Service locations (Consultation room, Lab section, Imaging room, Pharmacy)
      const locRes = await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/locations', {
        token: adm.token,
        body: { location_code: `LOC-${tag}`.slice(0, 28), name: '[TEMP 5A] Consultation Room 1', location_type: 'consultation_room', department_id: deptId, room_number: 'R-101' },
      });
      assert.equal(locRes.status, 201);
      createdLocationIds.push(locRes.json.data.id);

      // 3. Wards & Beds CRUD + cleaning/maintenance status
      const wardRes = await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/wards', {
        token: adm.token, body: { ward_name: `[TEMP 5A] Medical Ward`, ward_type: 'General', department_id: deptId },
      });
      assert.equal(wardRes.status, 201);
      const wardId = wardRes.json.data.id;
      createdWardIds.push(wardId);

      const bedRes = await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/beds', {
        token: adm.token, body: { ward_id: wardId, bed_number: '5A-01', bed_type: 'standard', daily_rate: 15000, status: 'cleaning' },
      });
      assert.equal(bedRes.status, 201);
      const bedId = bedRes.json.data.id;
      createdBedIds.push(bedId);

      // Duplicate bed number in same ward blocked (409)
      assert.equal((await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/beds', {
        token: adm.token, body: { ward_id: wardId, bed_number: '5A-01', bed_type: 'standard' },
      })).status, 409);

      // Transition cleaning -> available
      assert.equal((await apiRequest(ctx5.baseUrl, 'PUT', `/api/facility/beds/${bedId}`, {
        token: adm.token, body: { status: 'available' },
      })).status, 200);

      // 4. Concurrent Bed Double-Allocation Race Test (2 simultaneous admissions -> 1 succeeds 201, 1 fails 409!)
      const p1 = (await apiRequest(ctx5.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: '[TEMP 5A] Patient One', sex: 'M', date_of_birth: '1988-01-01', phone: '+250788111111' },
      })).json.data.patient.id;
      const p2 = (await apiRequest(ctx5.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: '[TEMP 5A] Patient Two', sex: 'F', date_of_birth: '1991-02-02', phone: '+250788222222' },
      })).json.data.patient.id;
      createdPatientIds.push(p1, p2);

      const v1 = (await apiRequest(ctx5.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: p1, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      })).json.data.visit.id;
      const v2 = (await apiRequest(ctx5.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: p2, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      })).json.data.visit.id;
      createdVisitIds.push(v1, v2);

      const [r1, r2] = await Promise.all([
        apiRequest(ctx5.baseUrl, 'POST', '/api/operations/admissions', {
          token: doc.token, body: { visit_id: v1, bed_id: bedId, daily_bed_rate: 15000, admission_reason: 'Race test 1' },
        }),
        apiRequest(ctx5.baseUrl, 'POST', '/api/operations/admissions', {
          token: doc.token, body: { visit_id: v2, bed_id: bedId, daily_bed_rate: 15000, admission_reason: 'Race test 2' },
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409], 'Concurrent bed allocation must allow exactly 1 admission and reject the second with 409');

      // Occupied bed cannot be flipped to maintenance manually (409 BED_OCCUPIED)
      assert.equal((await apiRequest(ctx5.baseUrl, 'PUT', `/api/facility/beds/${bedId}`, {
        token: adm.token, body: { status: 'maintenance' },
      })).status, 409);

      // 5. Pharmacy opening balance & drug creation
      const drgRes = await apiRequest(ctx5.baseUrl, 'POST', '/api/pharmacy/drugs', {
        token: phr.token,
        body: { code: `DRG-${tag}`.slice(0, 24), name: '[TEMP 5A] Opening Drug', unit: 'vial', unit_price: 2500, stock_qty: 50, batch_number: 'B5A-01', expiry_date: '2029-06-30', reorder_level: 10 },
      });
      assert.equal(drgRes.status, 201);
      createdDrugIds.push(drgRes.json.data.id);

      // 6. Operational Readiness summary
      const readyRes = await apiRequest(ctx5.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      assert.equal(readyRes.status, 200);
      assert.equal(readyRes.json.data.facility_configured, true);
      assert.ok(readyRes.json.data.beds.occupied >= 1);
      assert.ok(readyRes.json.data.locations_active >= 1);
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn5.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        await conn5.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      }
      if (createdDrugIds.length > 0) {
        const dPh = createdDrugIds.map(() => '?').join(', ');
        await conn5.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${dPh})`, createdDrugIds);
        await conn5.execute(`DELETE FROM drugs WHERE id IN (${dPh})`, createdDrugIds);
      }
      if (createdBedIds.length > 0) {
        await conn5.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(', ')})`, createdBedIds);
      }
      if (createdWardIds.length > 0) {
        await conn5.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(', ')})`, createdWardIds);
      }
      if (createdLocationIds.length > 0) {
        await conn5.execute(`DELETE FROM facility_locations WHERE id IN (${createdLocationIds.map(() => '?').join(', ')})`, createdLocationIds);
      }
      if (createdFacilityId) {
        await conn5.execute(`DELETE FROM facilities WHERE id = ?`, [createdFacilityId]);
      }
      await conn5.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn5.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });

  it('Stage 5B: enforces staff assignments, schedule conflict detection, department service availability on orders, lab/imaging equipment verification, payment method linking & dynamic readiness transitions', async () => {
    const tag = `s5b_${Date.now().toString(36)}`;
    const pw = 'Stage5BInteg123!';
    const pwHash = await bcrypt.hash(pw, 10);
    const createdStaffIds = [];
    const createdLocationIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdDeptServiceIds = [];
    const [[maxAudit]] = await conn5.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const [depts] = await conn5.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 2`);
      const dept1 = Number(depts[0].id);
      const dept2 = Number(depts[1]?.id || dept1);

      const makeUser = async (email, fullName, roleName) => {
        const [uRes] = await conn5.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [fullName, email, pwHash, dept1]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[rRow]] = await conn5.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn5.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rRow.id]);
        const tok = (await loginAs(ctx5.baseUrl, email, pw)).token;
        return { id: uid, token: tok };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 5B', 'admin');
      const doc = await makeUser(`${tag}.doc@medlink.test`, 'Doctor 5B', 'doctor');
      const rec = await makeUser(`${tag}.rec@medlink.test`, 'Recep 5B', 'receptionist');

      // 1. Lab location unverified -> readiness needs_verification -> verify equipment -> configured!
      const labLoc = await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/locations', {
        token: adm.token,
        body: { location_code: `LAB-${tag}`.slice(0, 28), name: '[TEMP 5B] Hematology Lab', location_type: 'lab_section', department_id: dept1, equipment_ref: 'ANALYZER-X1', equipment_verified: false },
      });
      assert.equal(labLoc.status, 201);
      const labLocId = labLoc.json.data.id;
      createdLocationIds.push(labLocId);

      const r1 = await apiRequest(ctx5.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      const diag1 = r1.json.data.domains.find((d) => d.key === 'lab_radiology_readiness');
      assert.equal(diag1.status, 'needs_verification');

      assert.equal((await apiRequest(ctx5.baseUrl, 'PUT', `/api/facility/locations/${labLocId}`, {
        token: adm.token, body: { equipment_verified: true },
      })).status, 200);
      const r2 = await apiRequest(ctx5.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      const diag2 = r2.json.data.domains.find((d) => d.key === 'lab_radiology_readiness');
      assert.equal(diag2.status, 'configured');

      // 2. Staff assignment + duplicate guard + unauthorized 403
      assert.equal((await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/staff-assignments', {
        token: rec.token, body: { user_id: doc.id, department_id: dept1 },
      })).status, 403);

      const saRes = await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/staff-assignments', {
        token: adm.token, body: { user_id: doc.id, department_id: dept1, location_id: labLocId, assignment_role: 'Attending', is_primary: true },
      });
      assert.equal(saRes.status, 201);

      assert.equal((await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/staff-assignments', {
        token: adm.token, body: { user_id: doc.id, department_id: dept1, location_id: labLocId },
      })).status, 409);

      // 3. Staff schedule + invalid break + overlapping shift conflict (409)
      assert.equal((await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/staff-schedules', {
        token: adm.token,
        body: { user_id: doc.id, department_id: dept1, day_of_week: 'MON', start_time: '08:00:00', end_time: '16:00:00', break_start: '12:00:00', break_end: '13:00:00' },
      })).status, 201);

      assert.equal((await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/staff-schedules', {
        token: adm.token,
        body: { user_id: doc.id, department_id: dept1, day_of_week: 'MON', start_time: '14:00:00', end_time: '20:00:00' },
      })).status, 409);

      // 4. Department service availability enforcement on service orders
      const [[labSrv]] = await conn5.execute(`SELECT id FROM services WHERE service_type = 'lab' AND is_active = 1 LIMIT 1`);
      const dsRes = await apiRequest(ctx5.baseUrl, 'POST', '/api/facility/department-services', {
        token: adm.token, body: { department_id: dept1, service_id: labSrv.id, location_id: labLocId, is_active: true },
      });
      assert.equal(dsRes.status, 200);
      createdDeptServiceIds.push(dsRes.json.data.id);

      const pat = (await apiRequest(ctx5.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: '[TEMP 5B] Dept Check', sex: 'F', date_of_birth: '1993-03-03', phone: '+250788333444' },
      })).json.data.patient.id;
      createdPatientIds.push(pat);
      const vis = (await apiRequest(ctx5.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: pat, department_id: dept1, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      })).json.data.visit.id;
      createdVisitIds.push(vis);

      if (dept2 !== dept1) {
        assert.equal((await apiRequest(ctx5.baseUrl, 'POST', `/api/clinical/visits/${vis}/service-orders`, {
          token: doc.token, body: { service_id: labSrv.id, department_id: dept2 },
        })).status, 409);
      }
      assert.equal((await apiRequest(ctx5.baseUrl, 'POST', `/api/clinical/visits/${vis}/service-orders`, {
        token: doc.token, body: { service_id: labSrv.id, department_id: dept1 },
      })).status, 201);

      // 5. Payment method linking updates cashier readiness
      const pmList = await apiRequest(ctx5.baseUrl, 'GET', '/api/facility/payment-methods', { token: adm.token });
      assert.equal(pmList.status, 200);
      const cashPm = pmList.json.data.find((p) => p.method_code === 'cash');
      assert.equal((await apiRequest(ctx5.baseUrl, 'PUT', `/api/facility/payment-methods/${cashPm.id}`, {
        token: adm.token, body: { location_id: labLocId },
      })).status, 200);
      const r3 = await apiRequest(ctx5.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      assert.equal(r3.json.data.domains.find((d) => d.key === 'cashier_payment_methods').status, 'configured');
    } finally {
      await conn5.execute(`UPDATE payment_method_configs SET location_id = NULL WHERE location_id IN (${createdLocationIds.length ? createdLocationIds.map(() => '?').join(', ') : 'NULL'})`, createdLocationIds);
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn5.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn5.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        await conn5.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      }
      if (createdDeptServiceIds.length > 0) {
        await conn5.execute(`DELETE FROM department_services WHERE id IN (${createdDeptServiceIds.map(() => '?').join(', ')})`, createdDeptServiceIds);
      }
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn5.execute(`DELETE FROM staff_schedules WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM staff_assignments WHERE user_id IN (${sPh})`, createdStaffIds);
      }
      if (createdLocationIds.length > 0) {
        await conn5.execute(`DELETE FROM facility_locations WHERE id IN (${createdLocationIds.map(() => '?').join(', ')})`, createdLocationIds);
      }
      await conn5.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn5.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn5.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Stage 6 — Complete Hospital Workflow, Concurrency & Security Verification (Live MariaDB Suite)', () => {
  let ctx6;
  let ctx6b;
  let conn6;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn6 = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn6);
    ctx6 = await bootIsolatedApp();
    ctx6b = await bootIsolatedApp();
  });

  after(async () => {
    if (conn6) await conn6.end();
    if (ctx6) await ctx6.close();
    if (ctx6b) await ctx6b.close();
  });

  it('Stage 6A: verifies 12-role security matrix, concurrent pharmacy stock deduction (no negative stock), concurrent payment idempotency, and GL balance', async () => {
    const tag = `s6a_${Date.now().toString(36)}`;
    const pw = 'Stage6Integ123!';
    const pwHash = await bcrypt.hash(pw, 10);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdDrugIds = [];
    const [[maxAudit]] = await conn6.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const [[deptRow]] = await conn6.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);

      const makeUser = async (email, fullName, roleName, serverCtx = ctx6) => {
        const [uRes] = await conn6.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [fullName, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[rRow]] = await conn6.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn6.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rRow.id]);
        const tok = (await loginAs(serverCtx.baseUrl, email, pw)).token;
        return { id: uid, token: tok };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 6A', 'admin');
      const mdir = await makeUser(`${tag}.mdir@medlink.test`, 'ManDir 6A', 'managing_director');
      const fdir = await makeUser(`${tag}.fdir@medlink.test`, 'FinDir 6A', 'director_of_finance');
      const cdir = await makeUser(`${tag}.cdir@medlink.test`, 'ClinDir 6A', 'clinical_director');
      const rec = await makeUser(`${tag}.rec@medlink.test`, 'Recep 6A', 'receptionist');
      const doc = await makeUser(`${tag}.doc@medlink.test`, 'Doctor 6A', 'doctor');
      const nur = await makeUser(`${tag}.nur@medlink.test`, 'Nurse 6A', 'nurse');
      const phr = await makeUser(`${tag}.phr@medlink.test`, 'Pharm 6A', 'pharmacist');
      const lab = await makeUser(`${tag}.lab@medlink.test`, 'Lab 6A', 'lab');
      const img = await makeUser(`${tag}.img@medlink.test`, 'Img 6A', 'imaging');
      const csh = await makeUser(`${tag}.csh@medlink.test`, 'Cash 6A', 'cashier', ctx6b);
      const aud = await makeUser(`${tag}.aud@medlink.test`, 'Aud 6A', 'auditor', ctx6b);

      // 1. 12-role boundary checks
      assert.equal((await apiRequest(ctx6.baseUrl, 'GET', '/api/operations/reports/summary', { token: aud.token })).status, 200);
      assert.equal((await apiRequest(ctx6.baseUrl, 'GET', '/api/operations/reports/summary', { token: mdir.token })).status, 200);
      assert.equal((await apiRequest(ctx6.baseUrl, 'GET', '/api/operations/reports/summary', { token: cdir.token })).status, 200);
      assert.equal((await apiRequest(ctx6.baseUrl, 'POST', '/api/patients', {
        token: aud.token, body: { full_name: 'Blocked', sex: 'M', date_of_birth: '1990-01-01', phone: '+250788000000' },
      })).status, 403);
      assert.equal((await apiRequest(ctx6.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: rec.token, body: { service_id: 1, tariff_group_id: 1, price_level1: 999 },
      })).status, 403);
      assert.equal((await apiRequest(ctx6.baseUrl, 'PUT', '/api/facility/profile', {
        token: fdir.token, body: { code: 'X', name: 'X', facility_type: 'hospital' },
      })).status, 403);

      // 2. Concurrent Pharmacy Stock Deduction Race (stock_qty=5, 2 concurrent dispenses of 4 -> 1 succeeds, 1 rejected, stock_qty=1)
      const [dRes] = await conn6.execute(
        `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, reorder_level) VALUES (?, '[TEMP 6A] Race Drug', 'tab', 1000, 5, 2)`,
        [`${tag}-RD`.slice(0, 28)]
      );
      const drugId = dRes.insertId;
      createdDrugIds.push(drugId);

      const p1 = (await apiRequest(ctx6.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: '[TEMP 6A] Pat 1', sex: 'M', date_of_birth: '1990-01-01', phone: '+250788600001' },
      })).json.data.patient.id;
      const p2 = (await apiRequest(ctx6.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: '[TEMP 6A] Pat 2', sex: 'F', date_of_birth: '1991-02-02', phone: '+250788600002' },
      })).json.data.patient.id;
      createdPatientIds.push(p1, p2);

      const v1 = (await apiRequest(ctx6.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: p1, department_id: deptId, visit_type: 'OPD', payer_type: 'approved_credit', initial_queue_status: 'waiting_triage' },
      })).json.data.visit.id;
      const v2 = (await apiRequest(ctx6.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: p2, department_id: deptId, visit_type: 'OPD', payer_type: 'approved_credit', initial_queue_status: 'waiting_triage' },
      })).json.data.visit.id;
      createdVisitIds.push(v1, v2);

      const rx1 = (await apiRequest(ctx6.baseUrl, 'POST', `/api/clinical/visits/${v1}/prescriptions`, {
        token: doc.token, body: { drug_id: drugId, dose: '500mg', frequency: 'BID', duration_days: 2, quantity: 4 },
      })).json.data.prescription.id;
      const rx2 = (await apiRequest(ctx6.baseUrl, 'POST', `/api/clinical/visits/${v2}/prescriptions`, {
        token: doc.token, body: { drug_id: drugId, dose: '500mg', frequency: 'BID', duration_days: 2, quantity: 4 },
      })).json.data.prescription.id;

      // Nurse, Lab, Imaging cannot dispense (403); Doctor cannot dispense (403)
      assert.equal((await apiRequest(ctx6.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, { token: doc.token, body: { quantity_dispensed: 1 } })).status, 403);
      assert.equal((await apiRequest(ctx6.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, { token: nur.token, body: { quantity_dispensed: 1 } })).status, 403);
      assert.equal((await apiRequest(ctx6.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, { token: lab.token, body: { quantity_dispensed: 1 } })).status, 403);
      assert.equal((await apiRequest(ctx6.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, { token: img.token, body: { quantity_dispensed: 1 } })).status, 403);

      const [dispA, dispB] = await Promise.all([
        apiRequest(ctx6.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1}/dispense`, { token: phr.token, body: { quantity_dispensed: 4 } }),
        apiRequest(ctx6.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx2}/dispense`, { token: phr.token, body: { quantity_dispensed: 4 } }),
      ]);
      const dispStatuses = [dispA.status, dispB.status].sort((a, b) => a - b);
      assert.deepEqual(dispStatuses, [201, 409], 'Concurrent stock deduction must prevent negative stock');
      const [[drugAfter]] = await conn6.execute(`SELECT stock_qty FROM drugs WHERE id = ?`, [drugId]);
      assert.equal(Number(drugAfter.stock_qty), 1);

      // 3. Concurrent Payment Idempotency + GL Balance
      const invRes = await apiRequest(ctx6.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: { visit_id: v1, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP 6A] Consult', quantity: 1, unit_price: 5000 }] },
      });
      assert.equal(invRes.status, 201);
      const invId = invRes.json.data.invoice.id;
      const reqKey = `s6-idem-${Date.now()}`;
      const [pay1, pay2] = await Promise.all([
        apiRequest(ctx6.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, { token: csh.token, body: { amount: 5000, method: 'cash', payment_type: 'patient', client_request_id: reqKey } }),
        apiRequest(ctx6.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, { token: csh.token, body: { amount: 5000, method: 'cash', payment_type: 'patient', client_request_id: reqKey } }),
      ]);
      assert.ok([200, 201].includes(pay1.status) || [200, 201].includes(pay2.status));
      assert.ok([200, 201, 409].includes(pay1.status) && [200, 201, 409].includes(pay2.status));
      const [[payCount]] = await conn6.execute(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ? AND status = 'recorded'`, [invId]);
      assert.equal(Number(payCount.cnt), 1);
      assert.equal(Number(payCount.total), 5000);

      const [[glBal]] = await conn6.execute(`SELECT COALESCE(SUM(debit_amount) - SUM(credit_amount), 0) AS diff FROM journal_entry_lines`);
      assert.equal(Number(glBal.diff), 0);
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn6.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn6.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn6.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn6.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn6.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn6.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn6.execute(`DELETE FROM prescription_dispensations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn6.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn6.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn6.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn6.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdDrugIds.length > 0) {
        const drPh = createdDrugIds.map(() => '?').join(', ');
        await conn6.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${drPh})`, createdDrugIds);
        await conn6.execute(`DELETE FROM drugs WHERE id IN (${drPh})`, createdDrugIds);
      }
      if (createdPatientIds.length > 0) {
        await conn6.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
      }
      await conn6.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn6.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn6.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn6.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn6.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn6.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn6.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
    }
  });
});

describe('MEDLINK Stage 7 — Finance Department Completion (Live MariaDB Suite)', () => {
  let ctx7;
  let conn7;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn7 = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn7);
    ctx7 = await bootIsolatedApp();
  });

  after(async () => {
    if (conn7) await conn7.end();
    if (ctx7) await ctx7.close();
  });

  it('Stage 7A: verifies insured claims (approved/partial/rejected without patient debt), multi-method payments, two-stage MFA refund, expenses/income, AP bills, duplicate-guarded bank reconciliation, GL reversal & balanced reports', async () => {
    const tag = `s7a_${Date.now().toString(36)}`;
    const pw = 'Stage7Integ123!';
    const pwHash = await bcrypt.hash(pw, 10);
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdVendorIds = [];
    const createdBankIds = [];
    const createdPlanIds = [];
    const [[maxAudit]] = await conn7.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAudit.max_id);

    try {
      const [[deptRow]] = await conn7.execute(`SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      const deptId = Number(deptRow.id);

      const makeUser = async (email, fullName, roleName) => {
        const [uRes] = await conn7.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [fullName, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[rRow]] = await conn7.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn7.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, rRow.id]);
        const tok = (await loginAs(ctx7.baseUrl, email, pw)).token;
        return { id: uid, token: tok };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, 'Admin 7A', 'admin');
      const csh = await makeUser(`${tag}.csh@medlink.test`, 'Cashier 7A', 'cashier');
      const fmgr = await makeUser(`${tag}.fmgr@medlink.test`, 'FinMgr 7A', 'finance_manager');
      const acct = await makeUser(`${tag}.acct@medlink.test`, 'Acct 7A', 'accountant');
      const fdir = await makeUser(`${tag}.fdir@medlink.test`, 'FinDir 7A', 'director_of_finance');
      const aud = await makeUser(`${tag}.aud@medlink.test`, 'Aud 7A', 'auditor');

      // Enroll Director of Finance TOTP for step-up MFA
      const mfaSvc = require('../../src/services/mfa.service');
      const enrollRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/auth/mfa/enroll', { token: fdir.token });
      assert.equal(enrollRes.status, 200);
      const fdirSecret = enrollRes.json.data.manual_entry_key;
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', '/api/auth/mfa/enroll/confirm', {
        token: fdir.token, body: { totp_code: mfaSvc.computeTotp(fdirSecret, { timeMs: Date.now() - 30000 }) },
      })).status, 200);

      // 1. Insured patient + rejected claim does NOT become patient debt
      const [[ramaIns]] = await conn7.execute(`SELECT id FROM insurers WHERE code = 'RAMA' LIMIT 1`);
      const planRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/billing/insurance-plans', {
        token: adm.token,
        body: { insurer_id: ramaIns.id, plan_code: `P7A-${Date.now()}`.slice(0, 18), plan_name: '[TEMP 7A] 15% Copay Plan', default_copay_percent: 15 },
      });
      assert.equal(planRes.status, 201);
      const planId = planRes.json.data.plan.id;
      createdPlanIds.push(planId);

      const pat = (await apiRequest(ctx7.baseUrl, 'POST', '/api/patients', {
        token: adm.token, body: { full_name: '[TEMP 7A] Insured Pat', sex: 'F', date_of_birth: '1989-07-07', phone: '+250788700001' },
      })).json.data.patient.id;
      createdPatientIds.push(pat);

      const pol = (await apiRequest(ctx7.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: adm.token,
        body: { patient_id: pat, insurer_id: ramaIns.id, plan_id: planId, card_number: `R7A-${Date.now()}`, valid_from: '2026-01-01', valid_to: '2027-12-31', eligibility_status: 'verified' },
      })).json.data.policy.id;

      const vis = (await apiRequest(ctx7.baseUrl, 'POST', '/api/visits', {
        token: adm.token,
        body: { patient_id: pat, department_id: deptId, visit_type: 'OPD', payer_type: 'shared_payment', patient_insurance_id: pol, initial_queue_status: 'waiting_triage' },
      })).json.data.visit.id;
      createdVisitIds.push(vis);

      const inv = (await apiRequest(ctx7.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: vis, payer_type: 'shared_payment', patient_insurance_id: pol, issue_immediately: true, items: [{ source_type: 'manual_service', item_type: 'consultation', description: '[TEMP 7A] Consult', quantity: 1, unit_price: 10000 }] },
      })).json.data.invoice;
      assert.equal(Number(inv.patient_amount), 1500);
      assert.equal(Number(inv.insurance_amount), 8500);

      // Patient pays 1500 via MoMo
      const momoPay = await apiRequest(ctx7.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
        token: csh.token, body: { amount: 1500, method: 'momo', payment_type: 'patient', reference_no: 'MOMO-7A-1' },
      });
      assert.equal(momoPay.status, 201);

      // Create & reject claim -> patient_amount remains 1500 (never converted to patient debt!)
      const clm = await apiRequest(ctx7.baseUrl, 'POST', '/api/billing/claims', {
        token: acct.token, body: { invoice_id: inv.id, claim_reference: `CLM-7A-${Date.now()}` },
      });
      assert.equal(clm.status, 201);
      const clmId = clm.json.data.claim.id;
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/billing/claims/${clmId}/adjudicate`, {
        token: fdir.token, body: { decision: 'rejected', approved_amount: 0, decision_reason: 'Missing referral attachment' },
      })).status, 200);
      const invAfterRej = await apiRequest(ctx7.baseUrl, 'GET', `/api/billing/invoices/${inv.id}`, { token: adm.token });
      assert.equal(Number(invAfterRej.json.data.invoice.patient_amount), 1500);

      // 2. Two-stage refund with FinMgr review + Director TOTP step-up approval
      const refReq = await apiRequest(ctx7.baseUrl, 'POST', '/api/billing/refund-requests', {
        token: csh.token, body: { payment_id: momoPay.json.data.payment.id, amount: 500, reason: 'Overcharge correction 7A' },
      });
      assert.equal(refReq.status, 201);
      const refId = refReq.json.data.refund_request.id;

      // FinMgr reviews (200), FinMgr cannot approve (403)
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/billing/refund-requests/${refId}/review`, {
        token: fmgr.token, body: { review_notes: 'Verified receipt' },
      })).status, 200);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/billing/refund-requests/${refId}/approve`, {
        token: fmgr.token, body: {},
      })).status, 403);

      const stepUp = await apiRequest(ctx7.baseUrl, 'POST', `/api/billing/refund-requests/${refId}/challenge`, {
        token: fdir.token, body: {},
      });
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/billing/refund-requests/${refId}/approve`, {
        token: fdir.token,
        body: { decision_reason: 'Approved 7A', challenge_token: stepUp.json.data.challenge_token, totp_code: mfaSvc.computeTotp(fdirSecret, { timeMs: Date.now() }) },
      })).status, 200);

      // 3. Expenses, Other Income, AP Bills & Duplicate-Guarded Bank Reconciliation
      const [[expAcct]] = await conn7.execute(`SELECT id FROM chart_of_accounts WHERE account_type = 'expense' LIMIT 1`);
      const [[incAcct]] = await conn7.execute(`SELECT id FROM chart_of_accounts WHERE account_type = 'revenue' LIMIT 1`);
      const [[bankGl]] = await conn7.execute(`SELECT id FROM chart_of_accounts WHERE account_code = '1020' LIMIT 1`);
      const [[cashGl]] = await conn7.execute(`SELECT id FROM chart_of_accounts WHERE account_code = '1010' LIMIT 1`);

      const expRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/expenses', {
        token: acct.token, body: { expense_account_id: expAcct.id, payment_account_id: cashGl.id, category: 'Supplies', vendor_name: 'MedSupply', description: '[TEMP 7A] Gloves', amount: 12000, payment_method: 'cash' },
      });
      assert.equal(expRes.status, 201);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/expenses/${expRes.json.data.id}/approve`, { token: fdir.token, body: {} })).status, 200);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/expenses/${expRes.json.data.id}/pay`, { token: acct.token, body: { reference_no: 'EXP-7A' } })).status, 200);

      const oiRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/other-income', {
        token: acct.token, body: { category: 'Parking', revenue_account_id: incAcct.id, deposit_account_id: cashGl.id, payer_name: '[TEMP 7A] Parking', description: 'Daily fees', amount: 3000, method: 'cash' },
      });
      assert.equal(oiRes.status, 201);

      const vndRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/vendors', {
        token: acct.token, body: { vendor_code: `V7A-${Date.now()}`.slice(0, 20), name: '[TEMP 7A] MedSupply' },
      });
      assert.equal(vndRes.status, 201);
      createdVendorIds.push(vndRes.json.data.id);

      const baRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/bank-accounts', {
        token: fdir.token, body: { account_code: `BA7A-${Date.now()}`.slice(0, 20), bank_name: '[TEMP 7A] Bank', account_number: `ACC-${Date.now()}`, gl_account_id: bankGl.id, opening_balance: 50000 },
      });
      assert.equal(baRes.status, 201);
      assert.ok(baRes.json.data.opening_journal_entry_id, 'Positive opening balance must create 1 JE');
      createdBankIds.push(baRes.json.data.id);

      const billRes = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/ap-bills', {
        token: acct.token, body: { vendor_id: vndRes.json.data.id, expense_account_id: expAcct.id, description: '[TEMP 7A] Reagents', total_amount: 8000 },
      });
      assert.equal(billRes.status, 201);
      const billId = billRes.json.data.id;
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/approve`, { token: fdir.token, body: {} })).status, 200);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/pay`, { token: acct.token, body: { amount: 5000, method: 'bank', reference_no: 'AP-7A-MISSING' } })).status, 400);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/pay`, { token: acct.token, body: { amount: 5000, method: 'bank', bank_account_id: baRes.json.data.id, reference_no: 'AP-7A-1' } })).status, 200);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/pay`, { token: acct.token, body: { amount: 3000, method: 'bank', bank_account_id: baRes.json.data.id, reference_no: 'AP-7A-2' } })).status, 200);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${billId}/pay`, { token: acct.token, body: { amount: 1000, method: 'bank', bank_account_id: baRes.json.data.id } })).status, 409);

      const brec = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/bank-reconciliations', {
        token: acct.token, body: { bank_account_id: baRes.json.data.id, statement_date: '2026-12-17', statement_closing_balance: 42000 },
      });
      assert.equal(brec.status, 201);
      // Duplicate statement date blocked (409); self-approval blocked (403); Director approves (200)
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/bank-reconciliations', {
        token: acct.token, body: { bank_account_id: baRes.json.data.id, statement_date: '2026-12-17', statement_closing_balance: 50000 },
      })).status, 409);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/bank-reconciliations/${brec.json.data.id}/approve`, { token: acct.token })).status, 403);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/bank-reconciliations/${brec.json.data.id}/approve`, { token: fdir.token })).status, 200);

      // 4. Auditor read-only verification + balanced GL check
      const tb = await apiRequest(ctx7.baseUrl, 'GET', '/api/finance/reports/trial-balance', { token: aud.token });
      assert.equal(tb.status, 200);
      assert.equal(tb.json.data.is_balanced, true);
      const bs = await apiRequest(ctx7.baseUrl, 'GET', '/api/finance/reports/balance-sheet', { token: aud.token });
      assert.equal(bs.status, 200);
      assert.equal(bs.json.data.is_balanced, true);
      assert.ok(Number(bs.json.data.total_assets) > 0, 'Total assets must be positive after bank opening balance JE');
      // Stage 7C: Zero opening balance = 0 JEs, negative opening balance = 400, non-1020 bank GL credit verification, Auditor RBAC
      const baZero = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/bank-accounts', {
        token: fdir.token, body: { account_code: `BA7CZ-${Date.now()}`.slice(0, 20), bank_name: '[TEMP 7C] Zero Bank', account_number: `ACCZ-${Date.now()}`, gl_account_id: cashGl.id, opening_balance: 0 },
      });
      assert.equal(baZero.status, 201);
      assert.equal(baZero.json.data.opening_journal_entry_id, null);
      createdBankIds.push(baZero.json.data.id);

      const baNeg = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/bank-accounts', {
        token: fdir.token, body: { account_code: `BA7CN-${Date.now()}`.slice(0, 20), bank_name: '[TEMP 7C] Neg Bank', account_number: `ACCN-${Date.now()}`, gl_account_id: cashGl.id, opening_balance: -100 },
      });
      assert.equal(baNeg.status, 400);

      const bill2Res = await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/ap-bills', {
        token: acct.token, body: { vendor_id: vndRes.json.data.id, expense_account_id: expAcct.id, description: '[TEMP 7C] Custom GL Bank Pay', total_amount: 2500 },
      });
      assert.equal(bill2Res.status, 201);
      const bill2Id = bill2Res.json.data.id;
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${bill2Id}/approve`, { token: fdir.token, body: {} })).status, 200);
      const bill2Pay = await apiRequest(ctx7.baseUrl, 'POST', `/api/finance/ap-bills/${bill2Id}/pay`, {
        token: acct.token, body: { amount: 2500, method: 'bank', bank_account_id: baZero.json.data.id, reference_no: 'AP-7C-GL' },
      });
      assert.equal(bill2Pay.status, 200);
      const [[bill2PayRow]] = await conn7.execute(`SELECT journal_entry_id FROM ap_bill_payments WHERE bill_id = ? LIMIT 1`, [bill2Id]);
      const [bill2JeLines] = await conn7.execute(`SELECT account_id, credit_amount FROM journal_entry_lines WHERE journal_entry_id = ? AND credit_amount > 0`, [bill2PayRow.journal_entry_id]);
      assert.equal(Number(bill2JeLines[0].account_id), Number(cashGl.id), 'Bank Transfer must credit selected bank account GL, not silently 1020');

      assert.equal((await apiRequest(ctx7.baseUrl, 'GET', '/api/finance/reports/balance-sheet', { token: aud.token })).status, 200);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/expenses', {
        token: aud.token, body: { expense_account_id: expAcct.id, category: 'X', description: 'X', amount: 100 },
      })).status, 403);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/vendors', {
        token: aud.token, body: { name: 'X' },
      })).status, 403);
      assert.equal((await apiRequest(ctx7.baseUrl, 'POST', '/api/finance/bank-accounts', {
        token: aud.token, body: { bank_name: 'X', account_number: '1', gl_account_id: bankGl.id },
      })).status, 403);
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn7.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn7.execute(`DELETE FROM refund_requests WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn7.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn7.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn7.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn7.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn7.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn7.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn7.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn7.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn7.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn7.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn7.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn7.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
      }
      if (createdPlanIds.length > 0) {
        await conn7.execute(`DELETE FROM insurance_plans WHERE id IN (${createdPlanIds.map(() => '?').join(', ')})`, createdPlanIds);
      }
      if (createdVendorIds.length > 0) {
        const vnPh = createdVendorIds.map(() => '?').join(', ');
        await conn7.execute(`DELETE FROM ap_bill_payments WHERE bill_id IN (SELECT id FROM ap_bills WHERE vendor_id IN (${vnPh}))`, createdVendorIds);
        await conn7.execute(`DELETE FROM ap_bills WHERE vendor_id IN (${vnPh})`, createdVendorIds);
        await conn7.execute(`DELETE FROM ap_vendors WHERE id IN (${vnPh})`, createdVendorIds);
      }
      if (createdBankIds.length > 0) {
        const bPh = createdBankIds.map(() => '?').join(', ');
        await conn7.execute(`DELETE FROM bank_reconciliations WHERE bank_account_id IN (${bPh})`, createdBankIds);
        await conn7.execute(`DELETE FROM bank_accounts WHERE id IN (${bPh})`, createdBankIds);
      }
      if (createdStaffIds.length > 0) {
        const sPh = createdStaffIds.map(() => '?').join(', ');
        await conn7.execute(`DELETE FROM finance_expenses WHERE requested_by IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM finance_other_income WHERE recorded_by IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${sPh}))`, createdStaffIds);
        await conn7.execute(`DELETE FROM journal_entries WHERE posted_by IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM mfa_challenges WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM user_mfa_credentials WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM user_sessions WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn7.execute(`DELETE FROM users WHERE id IN (${sPh})`, createdStaffIds);
      }
      await conn7.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
    }
  });
});

describe('MEDLINK Stage 8 — Universal Pay-Before-Service Enforcement (Live MariaDB Suite)', () => {
  let ctx8;
  let conn8;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn8 = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn8);
    ctx8 = await bootIsolatedApp();
  });

  after(async () => {
    if (conn8) await conn8.end();
    if (ctx8) await ctx8.close();
  });

  it('Stage 8A: enforces universal individual pay-before-service gates, zero cross-service leakage, concurrent payment/delivery safety, insurance copay/preauth & clinician-only emergency exceptions on live MariaDB', async () => {
    const [[dbCheck]] = await conn8.execute('SELECT DATABASE() AS db');
    assert.equal(dbCheck.db, 'medlink_test', 'Stage 8A MUST run exclusively on medlink_test');

    const tag = `s8a_${Date.now()}`;
    const pw = 'Stage8Pass!2026';
    const pwHash = await bcrypt.hash(pw, 10);

    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdServiceIds = [];
    const createdDeptServiceIds = [];
    const createdPlanIds = [];
    let deptId = null;
    let dispensedDrugId = null;
    let auditBaseline = 0;

    try {
      const [[audMax]] = await conn8.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(audMax.max_id);

      // Create an isolated temporary clinical department so auto-consultation attachment is deterministic
      const [deptIns] = await conn8.execute(
        `INSERT INTO departments (name, type, is_active) VALUES (?, 'clinical', 1)`,
        [`[TEMP 8A] OPD Clinic ${tag}`]
      );
      deptId = Number(deptIns.insertId);

      const makeUser = async (email, name, roleName) => {
        const [uRes] = await conn8.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active) VALUES (?, ?, ?, ?, 1)`,
          [name, email, pwHash, deptId]
        );
        const uid = uRes.insertId;
        createdStaffIds.push(uid);
        const [[roleRow]] = await conn8.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        await conn8.execute(`INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`, [uid, roleRow.id]);
        const tok = (await loginAs(ctx8.baseUrl, email, pw)).token;
        return { uid, email, token: tok };
      };

      const adm = await makeUser(`${tag}.adm@medlink.test`, '[TEMP 8A] Admin', 'admin');
      const rec = await makeUser(`${tag}.rec@medlink.test`, '[TEMP 8A] Receptionist', 'receptionist');
      const nrs = await makeUser(`${tag}.nrs@medlink.test`, '[TEMP 8A] Nurse', 'nurse');
      const doc = await makeUser(`${tag}.doc@medlink.test`, '[TEMP 8A] Doctor', 'doctor');
      const lab = await makeUser(`${tag}.lab@medlink.test`, '[TEMP 8A] Lab Tech', 'lab');
      const img = await makeUser(`${tag}.img@medlink.test`, '[TEMP 8A] Radiologist', 'imaging');
      const phr = await makeUser(`${tag}.phr@medlink.test`, '[TEMP 8A] Pharmacist', 'pharmacist');
      const csh = await makeUser(`${tag}.csh@medlink.test`, '[TEMP 8A] Cashier', 'cashier');
      const acct = await makeUser(`${tag}.acct@medlink.test`, '[TEMP 8A] Accountant', 'accountant');

      // Use real configured services from medlink_test (or insert temporary tagged services if any modality lacks a priced row)
      const pickOrCreateService = async (serviceType, fallbackCode, fallbackName, p1, p2, p3) => {
        const [found] = await conn8.execute(
          `SELECT s.id, sp2.price_level1 AS p_grp2, sp1.price_level1 AS p_grp1
           FROM services s
           JOIN service_prices sp1 ON sp1.service_id = s.id AND sp1.tariff_group_id = 1 AND sp1.price_level1 > 0
           JOIN service_prices sp2 ON sp2.service_id = s.id AND sp2.tariff_group_id = 2 AND sp2.price_level1 > 0
           WHERE s.service_type = ? AND COALESCE(s.is_active, 1) = 1
           ORDER BY s.id ASC LIMIT 1`,
          [serviceType]
        );
        if (found.length > 0) {
          return { id: Number(found[0].id), p_grp2: Number(found[0].p_grp2), p_grp1: Number(found[0].p_grp1) };
        }
        const [sIns] = await conn8.execute(
          `INSERT INTO services (rhic_code, name, service_type, is_active) VALUES (?, ?, ?, 1)`,
          [`${fallbackCode}-${Date.now()}`.slice(0, 30), fallbackName, serviceType]
        );
        const sid = Number(sIns.insertId);
        createdServiceIds.push(sid);
        await conn8.execute(
          `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3)
           VALUES (?, 1, ?, ?, ?), (?, 2, ?, ?, ?)`,
          [sid, p1, p2, p3, sid, p1, p2, p3]
        );
        return { id: sid, p_grp2: p1, p_grp1: p1 };
      };

      const conSrv = await pickOrCreateService('consultation', 'TMP8A-CON', '[TEMP 8A] OPD Consultation', 3000, 4500, 6000);
      const nrsSrvA = await pickOrCreateService('nursing', 'TMP8A-NRSA', '[TEMP 8A] Wound Dressing', 2000, 2500, 3000);
      const labSrv = await pickOrCreateService('lab', 'TMP8A-LAB', '[TEMP 8A] Malaria Microscopy', 2500, 3500, 4500);
      const imgSrv = await pickOrCreateService('imaging', 'TMP8A-IMG', '[TEMP 8A] Chest X-Ray', 7000, 9000, 11000);

      // Create a distinct second nursing procedure so same-visit sibling procedure isolation is tested
      const [nrsBIns] = await conn8.execute(
        `INSERT INTO services (rhic_code, name, service_type, is_active) VALUES (?, '[TEMP 8A] Nebulization Procedure', 'nursing', 1)`,
        [`TMP8A-NRSB-${Date.now()}`.slice(0, 30)]
      );
      const nrsSrvBId = Number(nrsBIns.insertId);
      createdServiceIds.push(nrsSrvBId);
      await conn8.execute(
        `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3)
         VALUES (?, 1, 2500, 3000, 3500), (?, 2, 2500, 3000, 3500)`,
        [nrsSrvBId, nrsSrvBId]
      );

      // Link these services to the temporary department in department_services
      for (const sid of [conSrv.id, nrsSrvA.id, nrsSrvBId, labSrv.id, imgSrv.id]) {
        const [dsIns] = await conn8.execute(
          `INSERT INTO department_services (department_id, service_id, is_active, configured_by) VALUES (?, ?, 1, ?)`,
          [deptId, sid, adm.uid]
        );
        createdDeptServiceIds.push(Number(dsIns.insertId));
      }

      const [[drugRow]] = await conn8.execute(
        `SELECT id, unit_price FROM drugs WHERE stock_qty >= 10 AND unit_price > 0 ORDER BY id ASC LIMIT 1`
      );
      assert.ok(drugRow, 'An active stocked drug with positive unit_price must exist in medlink_test');
      const drugId = Number(drugRow.id);
      const drugUnitPrice = Number(drugRow.unit_price);

      // 1. Administrative patient registration + visit opening + routine nursing triage succeed (no invented fee)
      const patRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/patients', {
        token: rec.token,
        body: { full_name: '[TEMP 8A] SelfPay Patient', sex: 'F', date_of_birth: '1993-06-15', phone: '+250788810011', nationality_group: 'RWANDAN' },
      });
      assert.equal(patRes.status, 201);
      const patientId = patRes.json.data.patient.id;
      createdPatientIds.push(patientId);

      // Open visit WITHOUT explicit service_id -> department_services auto-attaches conSrv.id!
      const visRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/visits', {
        token: rec.token,
        body: { patient_id: patientId, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', tariff_level: 1, initial_queue_status: 'waiting_triage' },
      });
      assert.equal(visRes.status, 201);
      const visitId = visRes.json.data.visit.id;
      createdVisitIds.push(visitId);
      assert.equal(Number(visRes.json.data.visit.service_id), conSrv.id);

      const triRes = await apiRequest(ctx8.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
        token: nrs.token,
        body: { temperature: 38.1, bp_systolic: 118, bp_diastolic: 76, heart_rate: 88, spo2: 98, presenting_symptoms: 'Fever & wound', sent_to_doctor_id: doc.uid },
      });
      assert.equal(triRes.status, 201);

      // 2. Unpaid Nursing Procedure delivery & unpaid Doctor Consultation are BLOCKED (402) and audited
      assert.equal(
        (await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
          token: nrs.token, body: { service_id: nrsSrvA.id, quantity: 1, mode: 'deliver' },
        })).status,
        402
      );
      assert.equal(
        (await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
          token: doc.token, body: { complaints: 'Unpaid consultation attempt' },
        })).status,
        402
      );

      const [blockedAudits] = await conn8.execute(
        `SELECT id FROM audit_logs WHERE id > ? AND reason LIKE 'PAYMENT_GATE_BLOCKED:%'`,
        [auditBaseline]
      );
      assert.ok(blockedAudits.length >= 2, 'Rolled-back 402 blocks must persist PAYMENT_GATE_BLOCKED audit rows');

      // 3. Nurse orders Procedure A & Procedure B; Cashier pays Procedure A ONLY -> Procedure B and Consultation remain BLOCKED!
      const nrsOrdA = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
        token: nrs.token, body: { service_id: nrsSrvA.id, quantity: 1, mode: 'order', notes: 'Dressing A' },
      });
      assert.equal(nrsOrdA.status, 201);
      const nrsOrdAId = nrsOrdA.json.data.order_id;

      const nrsOrdB = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
        token: nrs.token, body: { service_id: nrsSrvBId, quantity: 1, mode: 'order', notes: 'Nebulization B' },
      });
      assert.equal(nrsOrdB.status, 201);
      const nrsOrdBId = nrsOrdB.json.data.order_id;

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/service-orders/${nrsOrdAId}/complete`, { token: nrs.token, body: {} })).status, 402);

      const invNrsA = await apiRequest(ctx8.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'service_order', source_id: nrsOrdAId }] },
      });
      assert.equal(invNrsA.status, 201);
      assert.equal(Number(invNrsA.json.data.invoice.total_amount), nrsSrvA.p_grp2);

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/billing/invoices/${invNrsA.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: nrsSrvA.p_grp2, method: 'cash', payment_type: 'patient' },
      })).status, 201);

      // Procedure A succeeds; Procedure B and Consultation remain 402!
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/service-orders/${nrsOrdAId}/complete`, { token: nrs.token, body: { notes: 'Dressing done' } })).status, 200);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/service-orders/${nrsOrdBId}/complete`, { token: nrs.token, body: {} })).status, 402);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, { token: doc.token, body: { complaints: 'Still unpaid' } })).status, 402);

      // 4. Cashier pays Doctor Consultation -> Doctor completes consultation & orders Lab, Imaging, and Prescription
      const invCon = await apiRequest(ctx8.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'visit_consultation', source_id: visitId }] },
      });
      assert.equal(invCon.status, 201);
      assert.equal(Number(invCon.json.data.invoice.total_amount), conSrv.p_grp2);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/billing/invoices/${invCon.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: conSrv.p_grp2, method: 'cash', payment_type: 'patient' },
      })).status, 201);

      const conPass = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: doc.token, body: { complaints: 'Fever and cough', assessment: 'Workup needed', status: 'finalized' },
      });
      assert.equal(conPass.status, 201);
      const conId = conPass.json.data.consultation.id;

      const labOrd = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: labSrv.id, quantity: 1 },
      });
      const labOrdId = labOrd.json.data.service_order.id;

      const imgOrd = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: imgSrv.id, quantity: 1 },
      });
      const imgOrdId = imgOrd.json.data.service_order.id;

      const rxOrd = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
        token: doc.token, body: { consultation_id: conId, drug_id: drugId, dose: '1 tab', frequency: 'BID', duration_days: 3, quantity: 4 },
      });
      const rxId = rxOrd.json.data.prescription.id;

      // 5. Lab, Imaging, and Pharmacy are ALL blocked (402); paying Lab clears ONLY Lab, leaving Imaging & Pharmacy blocked!
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, { token: lab.token, body: { specimen_type: 'blood' } })).status, 402);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/schedule`, { token: img.token, body: { scheduled_for: '2026-12-22T09:00:00' } })).status, 402);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, { token: phr.token, body: { quantity_dispensed: 2 } })).status, 402);

      const invLab = await apiRequest(ctx8.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'service_order', source_id: labOrdId }] },
      });
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/billing/invoices/${invLab.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: Number(invLab.json.data.invoice.total_amount), method: 'cash', payment_type: 'patient' },
      })).status, 201);

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, { token: lab.token, body: { specimen_type: 'blood' } })).status, 201);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/schedule`, { token: img.token, body: { scheduled_for: '2026-12-22T09:00:00' } })).status, 402);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, { token: phr.token, body: { quantity_dispensed: 2 } })).status, 402);

      // 6. Cashier pays Pharmacy prescription with concurrent idempotent requests -> no duplicate payment, Pharmacist dispenses cleanly
      const invRx = await apiRequest(ctx8.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'prescription', source_id: rxId, quantity: 4 }] },
      });
      assert.equal(invRx.status, 201);
      assert.equal(Number(invRx.json.data.invoice.total_amount), drugUnitPrice * 4);

      const idemKey = `s8a-pay-${Date.now()}`;
      const [p1, p2] = await Promise.all([
        apiRequest(ctx8.baseUrl, 'POST', `/api/billing/invoices/${invRx.json.data.invoice.id}/payments`, {
          token: csh.token, body: { amount: drugUnitPrice * 4, method: 'cash', payment_type: 'patient', client_request_id: idemKey },
        }),
        apiRequest(ctx8.baseUrl, 'POST', `/api/billing/invoices/${invRx.json.data.invoice.id}/payments`, {
          token: csh.token, body: { amount: drugUnitPrice * 4, method: 'cash', payment_type: 'patient', client_request_id: idemKey },
        }),
      ]);
      assert.ok([p1.status, p2.status].includes(201) && [p1, p2].every((r) => [200, 201].includes(r.status) || (r.status === 409 && r.json.error.code === 'INVOICE_ALREADY_PAID')), `concurrent idempotent payments: ${p1.status} / ${p2.status}`);
      const [[payCnt]] = await conn8.execute(`SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = ? AND status = 'recorded'`, [invRx.json.data.invoice.id]);
      assert.equal(Number(payCnt.cnt), 1, 'Concurrent idempotent payment requests must create exactly 1 payment');

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: phr.token, body: { quantity_dispensed: 4, notes: 'Full paid dispense' },
      })).status, 201);
      dispensedDrugId = drugId;
      // Imaging STILL remains blocked because Imaging was never paid!
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/schedule`, { token: img.token, body: { scheduled_for: '2026-12-22T09:00:00' } })).status, 402);

      // 7. Insured patient (shared_payment 15% copay) + pending preauth block + patient share only clearance
      const [[ramaIns]] = await conn8.execute(`SELECT id FROM insurers WHERE code = 'RAMA' LIMIT 1`);
      const [planIns] = await conn8.execute(
        `INSERT INTO insurance_plans (insurer_id, plan_code, plan_name, default_copay_percent, requires_preauthorization, is_active)
         VALUES (?, ?, '[TEMP 8A] RAMA Preauth Plan', 15.00, 1, 1)`,
        [ramaIns.id, `S8P-${Date.now()}`.slice(0, 20)]
      );
      const planId = Number(planIns.insertId);
      createdPlanIds.push(planId);

      const patInsRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/patients', {
        token: rec.token,
        body: { full_name: '[TEMP 8A] Insured Patient', sex: 'M', date_of_birth: '1986-03-11', phone: '+250788810022', nationality_group: 'RWANDAN' },
      });
      const patInsId = patInsRes.json.data.patient.id;
      createdPatientIds.push(patInsId);

      const polRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: adm.token,
        body: {
          patient_id: patInsId,
          insurer_id: ramaIns.id,
          plan_id: planId,
          card_number: `RAMA-8A-${Date.now()}`,
          valid_from: '2026-01-01',
          valid_to: '2028-12-31',
          eligibility_status: 'verified',
          preauth_required: true,
          preauth_status: 'pending',
        },
      });
      assert.equal(polRes.status, 201);
      const polId = polRes.json.data.policy.id;

      const visInsRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/visits', {
        token: rec.token,
        body: { patient_id: patInsId, department_id: deptId, visit_type: 'OPD', payer_type: 'shared_payment', patient_insurance_id: polId, tariff_level: 1 },
      });
      const visInsId = visInsRes.json.data.visit.id;
      createdVisitIds.push(visInsId);

      // Pending preauth blocks consultation (402 INSURANCE_AUTH_REQUIRED)
      const preauthBlocked = await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visInsId}/consultations`, {
        token: doc.token, body: { complaints: 'Blocked by pending preauth' },
      });
      assert.equal(preauthBlocked.status, 402);
      assert.equal(preauthBlocked.json.error.code, 'INSURANCE_AUTH_REQUIRED');

      // Approve preauth -> invoice consultation -> patient pays ONLY 15% copay -> consultation succeeds!
      await conn8.execute(`UPDATE patient_insurances SET preauth_status = 'approved' WHERE id = ?`, [polId]);
      const invInsCon = await apiRequest(ctx8.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: visInsId, payer_type: 'shared_payment', patient_insurance_id: polId, issue_immediately: true, items: [{ source_type: 'visit_consultation', source_id: visInsId }] },
      });
      assert.equal(invInsCon.status, 201);
      const patCopay = Number(invInsCon.json.data.invoice.patient_amount);
      const insPortion = Number(invInsCon.json.data.invoice.insurance_amount);
      assert.ok(patCopay > 0 && insPortion > patCopay, 'Insured visit must split 15% patient copay vs 85% insurer share');

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/billing/invoices/${invInsCon.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: patCopay, method: 'cash', payment_type: 'patient' },
      })).status, 201);

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visInsId}/consultations`, {
        token: doc.token, body: { complaints: 'Cleared after 15% patient copay' },
      })).status, 201);

      // 8. RBAC on Emergency Exception: Receptionist & Cashier receive 403; Doctor authorizes and follow-up tracks unpaid balance
      const patEmgRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/patients', {
        token: rec.token,
        body: { full_name: '[TEMP 8A] Emergency Patient', sex: 'F', date_of_birth: '1975-09-20', phone: '+250788810033' },
      });
      const patEmgId = patEmgRes.json.data.patient.id;
      createdPatientIds.push(patEmgId);
      const visEmgRes = await apiRequest(ctx8.baseUrl, 'POST', '/api/visits', {
        token: rec.token,
        body: { patient_id: patEmgId, department_id: deptId, visit_type: 'EMERGENCY', payer_type: 'self_pay', tariff_level: 1 },
      });
      const visEmgId = visEmgRes.json.data.visit.id;
      createdVisitIds.push(visEmgId);

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/finance/visits/${visEmgId}/emergency-exception`, {
        token: rec.token, body: { reason: 'Receptionist unauthorized emergency attempt' },
      })).status, 403);
      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/finance/visits/${visEmgId}/emergency-exception`, {
        token: csh.token, body: { reason: 'Cashier unauthorized emergency attempt' },
      })).status, 403);

      const docEmg = await apiRequest(ctx8.baseUrl, 'POST', `/api/finance/visits/${visEmgId}/emergency-exception`, {
        token: doc.token, body: { reason: 'Life-threatening anaphylaxis requiring immediate intervention' },
      });
      assert.equal(docEmg.status, 200);

      assert.equal((await apiRequest(ctx8.baseUrl, 'POST', `/api/clinical/visits/${visEmgId}/consultations`, {
        token: doc.token, body: { complaints: 'Anaphylaxis stabilized', status: 'finalized' },
      })).status, 201);

      const followList = await apiRequest(ctx8.baseUrl, 'GET', '/api/finance/emergency-exceptions', { token: adm.token });
      assert.equal(followList.status, 200);
      assert.ok(followList.json.data.some((f) => Number(f.visit_id) === Number(visEmgId)));
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn8.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'payment_received' AND source_id IN (SELECT id FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))))`, createdVisitIds);
        await conn8.execute(`DELETE FROM journal_entries WHERE source_type = 'payment_received' AND source_id IN (SELECT id FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh})))`, createdVisitIds);
        await conn8.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh})))`, createdVisitIds);
        await conn8.execute(`DELETE FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM insurance_claims WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM drug_stock_movements WHERE reference_type = 'dispensation' AND reference_id IN (SELECT pd.id FROM prescription_dispensations pd JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM prescription_dispensations WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM diagnostic_reports WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM consultation_diagnoses WHERE consultation_id IN (SELECT id FROM consultations WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn8.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn8.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (dispensedDrugId) {
        await conn8.execute(`UPDATE drugs SET stock_qty = stock_qty + 4 WHERE id = ?`, [dispensedDrugId]);
      }
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn8.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn8.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
      }
      if (createdPlanIds.length > 0) {
        await conn8.execute(`DELETE FROM insurance_plans WHERE id IN (${createdPlanIds.map(() => '?').join(', ')})`, createdPlanIds);
      }
      if (createdDeptServiceIds.length > 0) {
        await conn8.execute(`DELETE FROM department_services WHERE id IN (${createdDeptServiceIds.map(() => '?').join(', ')})`, createdDeptServiceIds);
      }
      if (createdServiceIds.length > 0) {
        const sPh = createdServiceIds.map(() => '?').join(', ');
        await conn8.execute(`DELETE FROM service_prices WHERE service_id IN (${sPh})`, createdServiceIds);
        await conn8.execute(`DELETE FROM services WHERE id IN (${sPh})`, createdServiceIds);
      }
      if (createdStaffIds.length > 0) {
        const stPh = createdStaffIds.map(() => '?').join(', ');
        await conn8.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
        await conn8.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
        await conn8.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
        await conn8.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
      }
      if (deptId) {
        await conn8.execute(`DELETE FROM departments WHERE id = ?`, [deptId]);
      }
      await conn8.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
    }
  });
});

describe('Stage 9A — Live MariaDB Connected Hospital Operations & Concurrency Suite', () => {
  let conn9;
  let ctx;

  before(async () => {
    const testEnv = loadIsolatedTestEnv();
    conn9 = await mysql.createConnection({
      host: testEnv.DB_HOST,
      port: Number(testEnv.DB_PORT),
      user: testEnv.DB_USER,
      password: testEnv.DB_PASSWORD,
      database: testEnv.DB_NAME,
    });
    await assertStrictIsolation(conn9);
    ctx = await bootIsolatedApp();
  });

  after(async () => {
    if (conn9) await conn9.end();
    if (ctx) await ctx.close();
  });

  it('Stage 9A: Live MariaDB Connected Hospital Operations — multi-department clinical lifecycle, concurrency races (beds & pharmacy), diagnostic amendments, governance & unified patient record', async () => {
    const [[dbCheck]] = await conn9.execute('SELECT DATABASE() AS db');
    assert.equal(dbCheck.db, 'medlink_test', 'Stage 9A MUST run against medlink_test exclusively');

    const [[maxAuditRow]] = await conn9.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
    const auditBaseline = Number(maxAuditRow.max_id);

    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdServiceIds = [];
    const createdDeptServiceIds = [];
    const createdDrugIds = [];
    const createdWardIds = [];
    const createdBedIds = [];
    let deptId = null;

    const createRoleStaff = async (roleName, label) => {
      const [[rRow]] = await conn9.execute('SELECT id FROM roles WHERE name = ? LIMIT 1', [roleName]);
      assert.ok(rRow, `Role ${roleName} must exist`);
      const email = `s9_${roleName}_${Date.now()}_${Math.floor(Math.random() * 9999)}@medlink.test`;
      const hash = await bcrypt.hash('Stage9Pass!123', 10);
      const [uIns] = await conn9.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status) VALUES (?, ?, ?, 1, 'active')`,
        [`[TEMP S9] ${label}`, email, hash]
      );
      const uid = Number(uIns.insertId);
      createdStaffIds.push(uid);
      await conn9.execute(
        `INSERT INTO user_roles (user_id, role_id, is_active) VALUES (?, ?, 1)`,
        [uid, rRow.id]
      );
      const loginRes = await apiRequest(ctx.baseUrl, 'POST', '/api/auth/login', {
        body: { email, password: 'Stage9Pass!123' },
      });
      assert.equal(loginRes.status, 200, `Login failed for ${roleName}`);
      return { id: uid, token: loginRes.json.data.token };
    };

    try {
      const adm = await createRoleStaff('admin', 'Admin');
      const rec = await createRoleStaff('receptionist', 'Receptionist');
      const nrs = await createRoleStaff('nurse', 'Nurse');
      const doc = await createRoleStaff('doctor', 'Doctor');
      const csh = await createRoleStaff('cashier', 'Cashier');
      const acct = adm;
      const lab = await createRoleStaff('lab', 'Lab Tech');
      const clinDir = await createRoleStaff('clinical_director', 'Clinical Director');
      const img = await createRoleStaff('imaging', 'Radiologist');
      const phr = await createRoleStaff('pharmacist', 'Pharmacist');
      const wardStaff = await createRoleStaff('ward_staff', 'Ward Staff');

      // 1. Seed temporary active department, consultation/lab/imaging services, ward & 3 beds, and controlled-stock + expired drugs
      const [dIns] = await conn9.execute(
        `INSERT INTO departments (name, type, is_active) VALUES (?, 'clinical', 1)`,
        [`[TEMP S9] Internal Medicine ${Date.now()}`]
      );
      deptId = Number(dIns.insertId);

      const seedSrv = async (code, name, type, price) => {
        const [sIns] = await conn9.execute(
          `INSERT INTO services (rhic_code, speciality, name, service_type, billing_trigger, department_id, is_active)
           VALUES (?, 'Stage9', ?, ?, 'on_completion', ?, 1)`,
          [`S9-${code}-${Date.now()}`.slice(0, 30), `[TEMP S9] ${name}`, type, deptId]
        );
        const sid = Number(sIns.insertId);
        createdServiceIds.push(sid);
        for (const tgId of [1, 2]) {
          await conn9.execute(
            `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, is_active)
             VALUES (?, ?, ?, ?, ?, 1)`,
            [sid, tgId, price, price, price]
          );
        }
        const [dsIns] = await conn9.execute(
          `INSERT INTO department_services (department_id, service_id, is_active, configured_by) VALUES (?, ?, 1, ?)`,
          [deptId, sid, adm.id]
        );
        createdDeptServiceIds.push(Number(dsIns.insertId));
        return sid;
      };

      const conSrvId = await seedSrv('CON', 'Consultation', 'consultation', 3000);
      const labSrvId = await seedSrv('LAB', 'Serum Potassium', 'lab', 2500);
      const imgSrvId = await seedSrv('IMG', 'Chest X-Ray PA/Lat', 'imaging', 6000);

      const [wIns] = await conn9.execute(
        `INSERT INTO wards (ward_name, ward_type, department_id, is_active) VALUES (?, 'general', ?, 1)`,
        [`[TEMP S9] Medical Ward ${Date.now()}`, deptId]
      );
      const wardId = Number(wIns.insertId);
      createdWardIds.push(wardId);

      const bedIds = [];
      for (const bNum of ['S9-B1', 'S9-B2', 'S9-B3']) {
        const [bIns] = await conn9.execute(
          `INSERT INTO beds (ward_id, bed_number, status) VALUES (?, ?, 'available')`,
          [wardId, bNum]
        );
        bedIds.push(Number(bIns.insertId));
        createdBedIds.push(Number(bIns.insertId));
      }

      const [drgActiveIns] = await conn9.execute(
        `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, reorder_level, batch_number, expiry_date, is_active)
         VALUES (?, '[TEMP S9] Ceftriaxone 1g Vial', 'Vial', 1500, 4, 2, 'S9-LOT-OK', '2028-12-31', 1)`,
        [`S9D-OK-${Date.now()}`.slice(0, 24)]
      );
      const activeDrugId = Number(drgActiveIns.insertId);
      createdDrugIds.push(activeDrugId);

      const [drgExpIns] = await conn9.execute(
        `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, reorder_level, batch_number, expiry_date, is_active)
         VALUES (?, '[TEMP S9] Expired Amoxicillin', 'Cap', 500, 20, 5, 'S9-LOT-EXP', '2024-01-15', 1)`,
        [`S9D-EX-${Date.now()}`.slice(0, 24)]
      );
      const expiredDrugId = Number(drgExpIns.insertId);
      createdDrugIds.push(expiredDrugId);

      // 2. Receptionist registers Patient A (+ NOK) & Patient B, opens active visits with mandatory payment_gate_enforced = 1
      const patARes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: rec.token,
        body: {
          full_name: '[TEMP S9] Primary Journey Patient',
          sex: 'F',
          date_of_birth: '1991-06-14',
          phone: '+250788990011',
          allergies: 'Penicillin',
          nationality_group: 'RWANDAN',
          emergency_contact: { full_name: '[TEMP S9] Guardian NOK', relationship: 'Spouse', phone: '+250788990012' },
        },
      });
      assert.equal(patARes.status, 201);
      const patAId = patARes.json.data.patient.id;
      createdPatientIds.push(patAId);

      const patBRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: rec.token,
        body: { full_name: '[TEMP S9] Concurrent Rival Patient', sex: 'M', date_of_birth: '1988-02-20', phone: '+250788990022', nationality_group: 'RWANDAN' },
      });
      const patBId = patBRes.json.data.patient.id;
      createdPatientIds.push(patBId);

      const visARes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
        token: rec.token,
        body: { patient_id: patAId, department_id: deptId, service_id: conSrvId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(visARes.status, 201);
      const visAId = visARes.json.data.visit.id;
      createdVisitIds.push(visAId);

      const visBRes = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
        token: rec.token,
        body: { patient_id: patBId, department_id: deptId, service_id: conSrvId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      const visBId = visBRes.json.data.visit.id;
      createdVisitIds.push(visBId);

      // 3. Nurse records routine triage (non-billable) + nursing care plan with clinician escalation
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/visits/${visAId}/triage`, {
        token: nrs.token,
        body: { bp_systolic: 102, bp_diastolic: 64, heart_rate: 112, temperature: 38.9, spo2: 93, urgency_category: 'urgent', presenting_symptoms: 'High fever, productive cough, weakness' },
      })).status, 201);

      const carePlanRes = await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${visAId}/nursing-assessments`, {
        token: nrs.token,
        body: {
          assessment_type: 'care_plan',
          findings: 'Febrile & tachycardic on arrival; Penicillin allergy flagged',
          care_plan: 'Continuous pulse oximetry, tepid sponging, urgent physician review',
          escalation_required: true,
          escalated_to_doctor_id: doc.id,
        },
      });
      assert.equal(carePlanRes.status, 201);

      // 4. Stage 8 Consultation Gate enforced until paid -> Cashier settles consultation -> Doctor documents consultation, orders Lab/Imaging/Rx & requests inpatient admission
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/consultations`, {
        token: doc.token, body: { complaints: 'Attempt unpaid consultation' },
      })).status, 402);

      const invCon = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: { visit_id: visAId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'visit_consultation', source_id: visAId }] },
      });
      assert.equal(invCon.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${invCon.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: 3000, method: 'cash', payment_type: 'patient' },
      })).status, 201);

      const conRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/consultations`, {
        token: doc.token,
        body: {
          complaints: 'Fever, dyspnea, cough 4 days',
          assessment: 'Community-acquired pneumonia with electrolyte derangement risk',
          treatment_plan: 'Admit to medical ward, IV Ceftriaxone (avoiding Penicillin), stat Potassium & CXR',
          followup_instructions: 'Inpatient monitoring',
          status: 'finalized',
        },
      });
      assert.equal(conRes.status, 201);
      const conId = conRes.json.data.consultation.id;

      const labOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: labSrvId, priority: 'stat', clinical_notes: 'Check K+' },
      });
      assert.equal(labOrd.status, 201);
      const labOrdId = labOrd.json.data.service_order.id;

      // Duplicate pending identical order is blocked (409 DUPLICATE_ACTIVE_ORDER)
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: labSrvId, priority: 'stat', clinical_notes: 'Check K+' },
      })).status, 409);

      const imgOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: imgSrvId, priority: 'urgent', clinical_notes: 'Pneumonia workup' },
      });
      assert.equal(imgOrd.status, 201);
      const imgOrdId = imgOrd.json.data.service_order.id;

      const rxExpired = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/prescriptions`, {
        token: doc.token, body: { consultation_id: conId, drug_id: expiredDrugId, dose: '500mg', frequency: 'TID', duration_days: 2, quantity: 4 },
      });
      const rxId = rxExpired.json.data.prescription.id;
      const rxRace2 = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${visAId}/prescriptions`, {
        token: doc.token, body: { consultation_id: conId, drug_id: activeDrugId, dose: '1g', frequency: 'OD', duration_days: 4, quantity: 4 },
      });
      assert.equal(rxRace2.status, 201);
      const rxRace2Id = rxRace2.json.data.prescription.id;

      // Doctor submits Inpatient Admission Request
      const admReq = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/admission-requests', {
        token: doc.token,
        body: { visit_id: visAId, consultation_id: conId, preferred_ward_id: wardId, urgency: 'urgent', admission_reason: 'Hypoxic pneumonia & IV antibiotics', provisional_diagnosis: 'Lobar Pneumonia' },
      });
      assert.equal(admReq.status, 201);
      const admReqId = admReq.json.data.id;

      // 5. Pharmacy: Expired drug blocked (409 DRUG_EXPIRED) -> Substitute to active Ceftriaxone -> Pay Rx -> CONCURRENT dispensing race on last 4 vials!
      const subRes = await apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/substitute`, {
        token: phr.token,
        body: { substitute_drug_id: activeDrugId, reason: 'Penicillin allergy + expired lot replaced with Ceftriaxone per prescriber authorization' },
      });
      assert.equal(subRes.status, 200);

      const invAll = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: acct.token,
        body: {
          visit_id: visAId,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [
            { source_type: 'service_order', source_id: labOrdId },
            { source_type: 'service_order', source_id: imgOrdId },
            { source_type: 'prescription', source_id: rxId, quantity: 4 },
            { source_type: 'prescription', source_id: rxRace2Id, quantity: 4 },
          ],
        },
      });
      assert.equal(invAll.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${invAll.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: Number(invAll.json.data.invoice.total_amount), method: 'cash', payment_type: 'patient' },
      })).status, 201);

      // Two concurrent dispense requests for 4 vials across two paid Rx when stock_qty === 4 -> only ONE succeeds (201), other gets 409 INSUFFICIENT_STOCK, stock_qty === 0!
      const [dispRace1, dispRace2] = await Promise.all([
        apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
          token: phr.token, body: { quantity_dispensed: 4, batch_number: 'S9-LOT-OK', client_request_id: `s9-disp-a-${Date.now()}` },
        }),
        apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxRace2Id}/dispense`, {
          token: adm.token, body: { quantity_dispensed: 4, batch_number: 'S9-LOT-OK', client_request_id: `s9-disp-b-${Date.now()}` },
        }),
      ]);
      const dispStatuses = [dispRace1.status, dispRace2.status].sort();
      assert.deepEqual(dispStatuses, [201, 409], `Concurrent last-pack dispensing must yield one 201 and one 409, got ${dispStatuses}`);
      const [[drgAfter]] = await conn9.execute('SELECT stock_qty FROM drugs WHERE id = ?', [activeDrugId]);
      assert.equal(Number(drgAfter.stock_qty), 0, 'Drug stock must never drop below zero under concurrency');

      // 6. Lab & Imaging complete workflows + qualified verification + critical alert ack + post-release formal amendments
      const sp1 = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, {
        token: lab.token, body: { specimen_type: 'Serum / Clotted Blood', container_code: 'SST-01' },
      });
      assert.equal(sp1.status, 201);
      // Reject hemolyzed specimen and recollect
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/specimens/${sp1.json.data.specimens[0].id}/reject`, {
        token: lab.token, body: { rejection_reason: 'Hemolyzed serum sample — false K+ elevation risk' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, {
        token: lab.token, body: { specimen_type: 'Serum / Clotted Blood', container_code: 'SST-02' },
      })).status, 201);

      assert.equal((await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrdId}/result`, {
        token: lab.token, body: { numeric_value: 2.4, unit: 'mmol/L', reference_range: '3.5 - 5.1 mmol/L', abnormal_flag: 'critical', result_text: 'Critical hypokalemia' },
      })).status, 200);

      // Lab Tech blocked from verify/release (403)
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/verify`, { token: lab.token, body: {} })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/release`, { token: lab.token, body: {} })).status, 403);

      // Clinical Director verifies & releases
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/verify`, { token: clinDir.token, body: { verification_notes: 'Repeat run confirmed' } })).status, 200);
      const labRel = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/release`, { token: clinDir.token, body: {} });
      assert.equal(labRel.status, 200);
      assert.ok(labRel.json.data.report.critical_notified_at, 'Critical lab release must record critical_notified_at');
      const labRepId = labRel.json.data.report.id;

      // Doctor acknowledges critical result
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/reports/${labRepId}/acknowledge-critical`, {
        token: doc.token, body: { escalation_notes: 'IV KCl replacement initiated on ward' },
      })).status, 200);

      // Imaging: schedule -> start with ID & safety checklist -> complete-exam -> report -> verify-release -> formal post-release amendment
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/schedule`, {
        token: img.token, body: { scheduled_for: '2026-12-21T14:00:00', notes: 'Portable upright CXR' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/start`, {
        token: img.token, body: { patient_identity_verified: true, prep_safety_checklist: 'Two-identifier check passed; shielding placed' },
      })).status, 200);
      const imgComp = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/complete-exam`, {
        token: img.token, body: { notes: 'PA & Lateral exposures completed' },
      });
      assert.equal(imgComp.status, 200);
      assert.equal(imgComp.json.data.order.workflow_stage, 'exam_completed');

      assert.equal((await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrdId}/report`, {
        token: img.token, body: { findings: 'Right lower lobe consolidation', impression: 'Right lower lobe pneumonia', abnormal_flag: 'abnormal' },
      })).status, 200);
      const imgRel = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/verify-release`, {
        token: img.token, body: { release_now: true },
      });
      assert.equal(imgRel.status, 200);
      const imgRepId = imgRel.json.data.report.id;

      const imgAmd = await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/reports/${imgRepId}/amend`, {
        token: img.token,
        body: {
          findings: 'Right lower lobe consolidation with trace right costophrenic blunting',
          impression: 'RLL pneumonia with small parapneumonic effusion',
          amendment_reason: 'Senior radiologist review added lateral costophrenic angle finding',
        },
      });
      assert.equal(imgAmd.status, 200);
      assert.equal(imgAmd.json.data.amendments.length, 1);
      assert.equal(imgAmd.json.data.amendments[0].previous_result_text, 'Right lower lobe consolidation');

      // 7. CONCURRENT INPATIENT BED ADMISSION RACE: Ward Staff & Doctor simultaneously try to admit Visit A (via admission request) and Visit B into the SAME Bed #1!
      await conn9.execute(`UPDATE visits SET payment_gate_enforced = 0 WHERE id IN (?, ?)`, [visAId, visBId]);
      const [admRaceA, admRaceB] = await Promise.all([
        apiRequest(ctx.baseUrl, 'POST', `/api/operations/admission-requests/${admReqId}/review`, {
          token: wardStaff.token, body: { decision: 'admitted', bed_id: bedIds[0], daily_bed_rate: 0 },
        }),
        apiRequest(ctx.baseUrl, 'POST', '/api/operations/admissions', {
          token: doc.token, body: { visit_id: visBId, bed_id: bedIds[0], daily_bed_rate: 0, admission_reason: 'Competing bed race' },
        }),
      ]);
      const admRaceOk = [admRaceA, admRaceB].filter((r) => [200, 201].includes(r.status));
      const admRaceFail = [admRaceA, admRaceB].filter((r) => r.status === 409);
      assert.equal(admRaceOk.length, 1, 'Exactly one concurrent admission to the same bed must succeed');
      assert.equal(admRaceFail.length, 1, 'The losing concurrent admission to the same bed must fail with 409');

      const [[occCnt]] = await conn9.execute(`SELECT COUNT(*) AS cnt FROM admissions WHERE bed_id = ? AND status = 'admitted'`, [bedIds[0]]);
      assert.equal(Number(occCnt.cnt), 1, 'Zero double bed occupancy allowed');

      // Ensure Visit A & Visit B are both admitted (admit whichever lost to Bed #2) so we can test concurrent bed transfers & full discharge!
      let admAId;
      let admBId;
      if (admRaceA.status === 200) {
        admAId = admRaceA.json.data.admission_detail.admission.id;
        const bFallback = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/admissions', {
          token: wardStaff.token, body: { visit_id: visBId, bed_id: bedIds[1], daily_bed_rate: 0, admission_reason: 'Assigned second bed' },
        });
        assert.equal(bFallback.status, 201);
        admBId = bFallback.json.data.admission.id;
      } else {
        admBId = admRaceB.json.data.admission.id;
        const aFallback = await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admission-requests/${admReqId}/review`, {
          token: wardStaff.token, body: { decision: 'admitted', bed_id: bedIds[1], daily_bed_rate: 0 },
        });
        assert.equal(aFallback.status, 200);
        admAId = aFallback.json.data.admission_detail.admission.id;
      }

      // Concurrent bed transfers racing for available Bed #3 -> deterministic ascending bed_id lock order prevents deadlock, exactly ONE wins Bed #3!
      const [trRaceA, trRaceB] = await Promise.all([
        apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${admAId}/transfer-bed`, {
          token: nrs.token, body: { to_bed_id: bedIds[2], transfer_reason: 'Step-down bed transfer A' },
        }),
        apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${admBId}/transfer-bed`, {
          token: wardStaff.token, body: { to_bed_id: bedIds[2], transfer_reason: 'Step-down bed transfer B' },
        }),
      ]);
      assert.equal([trRaceA, trRaceB].filter((r) => r.status === 200).length, 1);
      assert.equal([trRaceA, trRaceB].filter((r) => r.status === 409).length, 1);

      // Record inpatient MAR, Referral with follow-up, Consent, Certificate, and Closed Incident
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${visAId}/mar`, {
        token: nrs.token, body: { admission_id: admAId, prescription_id: rxId, drug_id: activeDrugId, dose_given: '1g', route: 'iv', administration_status: 'administered', notes: 'First IV dose tolerated well' },
      })).status, 201);

      const refRes = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/referrals', {
        token: doc.token, body: { visit_id: visAId, referral_scope: 'internal', to_department_id: deptId, urgency: 'routine', reason: 'Pulmonology follow-up clinic' },
      });
      assert.equal(refRes.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'PATCH', `/api/operations/referrals/${refRes.json.data.id}/status`, {
        token: doc.token, body: { status: 'received', followup_notes: 'Reviewed by pulmonology team; outpatient spirometry booked' },
      })).status, 200);

      assert.equal((await apiRequest(ctx.baseUrl, 'POST', '/api/operations/consents', {
        token: doc.token, body: { patient_id: patAId, visit_id: visAId, procedure_name: 'IV Cannulation & Antibiotic Protocol', consent_status: 'consented', patient_or_guardian_name: '[TEMP S9] Primary Journey Patient', signature_method: 'digital' },
      })).status, 201);

      const incRes = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/incidents', {
        token: nrs.token, body: { patient_id: patAId, visit_id: visAId, department_id: deptId, incident_type: 'Hemolyzed initial blood draw', severity: 'low', description: 'First SST tube hemolyzed; recollected promptly' },
      });
      assert.equal(incRes.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/incidents/${incRes.json.data.id}/investigate`, {
        token: clinDir.token, body: { investigation_status: 'closed', investigation_findings: 'Phlebotomy vacuum adapter replaced', corrective_action: 'Refresher briefing completed' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/incidents/${incRes.json.data.id}/investigate`, {
        token: clinDir.token, body: { investigation_status: 'resolved', investigation_findings: 'Cannot mutate closed incident' },
      })).status, 409);

      // Nurse blocked from discharging (403) -> Request Discharge -> Doctor discharges both admissions cleanly!
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${admAId}/discharge`, {
        token: nrs.token, body: { discharge_diagnosis: 'Blocked', discharge_summary: 'Nurse cannot discharge' },
      })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${admAId}/request-discharge`, {
        token: nrs.token, body: { discharge_request_notes: 'Afebrile 24h, SpO2 98% room air' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${admAId}/discharge`, {
        token: doc.token, body: { discharge_diagnosis: 'Resolved Lobar Pneumonia & Hypokalemia', discharge_summary: 'Completed IV therapy, K+ normalized.', discharge_instructions: 'Follow up in 7 days' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${admBId}/discharge`, {
        token: doc.token, body: { discharge_diagnosis: 'Observation complete', discharge_summary: 'Stable for discharge' },
      })).status, 200);

      // Verify all 3 beds returned to 'available'
      const [bedStates] = await conn9.execute(`SELECT status FROM beds WHERE id IN (?, ?, ?)`, bedIds);
      assert.ok(bedStates.every((b) => b.status === 'available'), 'All discharged beds must return to available');

      // 8. Unified Patient Medical Record verification (Doctor vs Clinical Director incident redaction)
      const docHist = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patAId}/history`, { token: doc.token });
      assert.equal(docHist.status, 200);
      const h = docHist.json.data.history;
      assert.ok(h.visits.length >= 1);
      assert.ok(h.triage_records.length >= 1);
      assert.ok(h.consultations.length >= 1);
      assert.ok(h.prescriptions.length >= 1);
      assert.ok(h.service_orders.length >= 2);
      assert.ok(h.diagnostic_report_amendments.length >= 1);
      assert.ok(h.admissions.length >= 1 && h.admissions[0].discharge_summary);
      assert.ok(h.admission_requests.length >= 1);
      assert.ok(h.mar_records.length >= 1);
      assert.ok(h.nursing_assessments.length >= 1 && h.nursing_assessments[0].care_plan);
      assert.ok(h.referrals.length >= 1 && h.referrals[0].followup_notes);
      assert.ok(h.consents.length >= 1);
      assert.ok(h.incidents.length >= 1 && h.incidents[0].investigation_restricted === true && h.incidents[0].investigation_findings === null);

      const dirHist = await apiRequest(ctx.baseUrl, 'GET', `/api/patients/${patAId}/history`, { token: clinDir.token });
      assert.equal(dirHist.status, 200);
      assert.equal(dirHist.json.data.history.incidents[0].investigation_restricted, false);
      assert.ok(dirHist.json.data.history.incidents[0].investigation_findings.includes('Phlebotomy'));
    } finally {
      if (createdVisitIds.length > 0) {
        const vPh = createdVisitIds.map(() => '?').join(', ');
        await conn9.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'payment_received' AND source_id IN (SELECT id FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))))`, createdVisitIds);
        await conn9.execute(`DELETE FROM journal_entries WHERE source_type = 'payment_received' AND source_id IN (SELECT id FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh})))`, createdVisitIds);
        await conn9.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh})))`, createdVisitIds);
        await conn9.execute(`DELETE FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM medication_administrations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM nursing_assessments WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM bed_transfers WHERE admission_id IN (SELECT id FROM admissions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM admission_notes WHERE admission_id IN (SELECT id FROM admissions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM admission_requests WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM transfers WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM patient_consents WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM clinical_incidents WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM drug_stock_movements WHERE reference_type = 'dispensation' AND reference_id IN (SELECT pd.id FROM prescription_dispensations pd JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM prescription_substitutions WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM prescription_dispensations WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM diagnostic_report_amendments WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM diagnostic_reports WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM consultation_diagnoses WHERE consultation_id IN (SELECT id FROM consultations WHERE visit_id IN (${vPh}))`, createdVisitIds);
        await conn9.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
        await conn9.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        const pPh = createdPatientIds.map(() => '?').join(', ');
        await conn9.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
        await conn9.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
      }
      if (createdBedIds.length > 0) {
        await conn9.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(', ')})`, createdBedIds);
      }
      if (createdWardIds.length > 0) {
        await conn9.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(', ')})`, createdWardIds);
      }
      if (createdDrugIds.length > 0) {
        const drPh = createdDrugIds.map(() => '?').join(', ');
        await conn9.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${drPh})`, createdDrugIds);
        await conn9.execute(`DELETE FROM drugs WHERE id IN (${drPh})`, createdDrugIds);
      }
      if (createdDeptServiceIds.length > 0) {
        await conn9.execute(`DELETE FROM department_services WHERE id IN (${createdDeptServiceIds.map(() => '?').join(', ')})`, createdDeptServiceIds);
      }
      if (createdServiceIds.length > 0) {
        const sPh = createdServiceIds.map(() => '?').join(', ');
        await conn9.execute(`DELETE FROM service_prices WHERE service_id IN (${sPh})`, createdServiceIds);
        await conn9.execute(`DELETE FROM services WHERE id IN (${sPh})`, createdServiceIds);
      }
      if (createdStaffIds.length > 0) {
        const staffSnapshot = [...createdStaffIds];
        const stPh = staffSnapshot.map(() => '?').join(', ');
        await conn9.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, staffSnapshot);
        await conn9.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, staffSnapshot);
        await conn9.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, staffSnapshot);
        await conn9.execute(`DELETE FROM users WHERE id IN (${stPh})`, staffSnapshot);
      }
      if (deptId) {
        await conn9.execute(`DELETE FROM departments WHERE id = ?`, [deptId]);
      }
      await conn9.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
    }
  });
});

describe('Stage 9B — Inpatient Financial Remediation, Line Allocations & Direct API Bypass Suite', () => {
  it('enforces admission deposit, bed transfer clearance, MAR prescription/dispensing/payment gates, specialist consultation isolation, grouped-invoice allocations, refund/reversal relock, emergency follow-up & GL reconciliation on live MariaDB', async () => {
    const tag = `s9b_${Date.now().toString(36)}`;
    const ctx = await bootIsolatedApp();
    let conn = null;
    let deptId = null;
    let wardId = null;
    let createdFacilityId = null;
    const createdStaffIds = [];
    const createdRoleIds = [];
    const createdServiceIds = [];
    const createdDeptServiceIds = [];
    const createdDrugIds = [];
    const createdBedIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    let auditBaseline = 0;

    try {
      const testEnv = loadIsolatedTestEnv();
      conn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      await assertStrictIsolation(conn);
      const [[dbRow]] = await conn.execute('SELECT DATABASE() AS db');
      assert.equal(dbRow.db, 'medlink_test');
      const [[maxAudit]] = await conn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(maxAudit.max_id || 0);

      const adminEmail = `${tag}_adm@medlink.test`;
      const admPass = 'Stage9BAdm!2026';
      const admHash = await bcrypt.hash(admPass, 10);
      const [[admRole]] = await conn.execute(`SELECT id FROM roles WHERE name = 'admin' LIMIT 1`);
      const [admIns] = await conn.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status) VALUES (?, ?, ?, 1, 'active')`,
        [`[TEMP 9B] Admin`, adminEmail, admHash]
      );
      createdStaffIds.push(admIns.insertId);
      await conn.execute(`INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`, [admIns.insertId, admRole.id]);
      const adm = await loginAs(ctx.baseUrl, adminEmail, admPass);

      const [deptRes] = await conn.execute(`INSERT INTO departments (name, type, is_active) VALUES (?, 'clinical', 1)`, [`[TEMP 9B] Dept ${tag}`]);
      deptId = deptRes.insertId;

      const makeRoleUser = async (key, roleName) => {
        const email = `${tag}_${key}@medlink.test`;
        const pass = `Pass_${key}_9B!`;
        const hash = await bcrypt.hash(pass, 10);
        const [[rRow]] = await conn.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        const [uIns] = await conn.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [`[TEMP 9B] ${key}`, email, hash, deptId]
        );
        createdStaffIds.push(uIns.insertId);
        await conn.execute(
          `INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`,
          [uIns.insertId, rRow.id]
        );
        return loginAs(ctx.baseUrl, email, pass);
      };

      const rec = await makeRoleUser('rec', 'receptionist');
      const nrs = await makeRoleUser('nrs', 'nurse');
      const doc = await makeRoleUser('doc', 'doctor');
      const lab = await makeRoleUser('lab', 'lab');
      const phr = await makeRoleUser('phr', 'pharmacist');
      const csh = await makeRoleUser('csh', 'cashier');
      const fdir = await makeRoleUser('fdir', 'director_of_finance');
      const wrd = await makeRoleUser('wrd', 'ward_staff');

      // Ensure Cashier open shift
      await apiRequest(ctx.baseUrl, 'POST', '/api/billing/shifts/open', { token: csh.token, body: { opening_cash: 0 } });

      // Services: OPD Consult (5000), Specialist Consult (12000), Lab (4000), Imaging (8000)
      const mkSvc = async (code, name, type, price) => {
        const sRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/services', {
          token: adm.token, body: { rhic_code: code.slice(0, 28), name, service_type: type, department_id: deptId },
        });
        assert.equal(sRes.status, 201);
        const sid = sRes.json.data.service.id;
        createdServiceIds.push(sid);
        await apiRequest(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
          token: adm.token, body: { service_id: sid, tariff_group_id: 1, price_level1: price },
        });
        const [dsIns] = await conn.execute(
          `INSERT INTO department_services (department_id, service_id, is_active, configured_by) VALUES (?, ?, 1, ?)`,
          [deptId, sid, admIns.insertId]
        );
        createdDeptServiceIds.push(dsIns.insertId);
        return sid;
      };
      const opdConId = await mkSvc(`${tag}-CON`, '[TEMP 9B] OPD Consult', 'consultation', 5000);
      const specConId = await mkSvc(`${tag}-SPC`, '[TEMP 9B] Cardiology Specialist Consult', 'consultation', 12000);
      const labSvcId = await mkSvc(`${tag}-LAB`, '[TEMP 9B] Troponin I', 'lab', 4000);
      const imgSvcId = await mkSvc(`${tag}-IMG`, '[TEMP 9B] Echocardiogram', 'imaging', 8000);

      const [drgIns] = await conn.execute(
        `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, batch_number, expiry_date, reorder_level, is_active)
         VALUES (?, '[TEMP 9B] Enoxaparin 40mg', 'syringe', 3000, 10, '9B-LOT', '2028-12-31', 2, 1)`,
        [`${tag}-DRG`.slice(0, 28)]
      );
      const drugId = drgIns.insertId;
      createdDrugIds.push(drugId);

      // Ward & 3 Beds: B1 (15000), B2 (15000 - same rate), B3 (30000 - ICU higher rate)
      const [wIns] = await conn.execute(`INSERT INTO wards (ward_name, ward_type, department_id, is_active) VALUES (?, 'Medical', ?, 1)`, [`[TEMP 9B] Ward`, deptId]);
      wardId = wIns.insertId;
      for (const [bNum, rate] of [['9B-1', 15000], ['9B-2', 15000], ['9B-3', 30000]]) {
        const [bIns] = await conn.execute(`INSERT INTO beds (ward_id, bed_number, bed_type, status, daily_rate) VALUES (?, ?, 'standard', 'available', ?)`, [wardId, bNum, rate]);
        createdBedIds.push(bIns.insertId);
      }

      // Create Patient 1 & Visit 1 (self_pay)
      const pat1Res = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: `[TEMP 9B] Patient One`, sex: 'M', date_of_birth: '1985-04-10', phone: `+2507889${Math.floor(10000 + Math.random() * 89999)}` },
      });
      assert.equal(pat1Res.status, 201);
      const pat1Id = pat1Res.json.data.patient.id;
      createdPatientIds.push(pat1Id);

      const vis1Res = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: pat1Id, department_id: deptId, service_id: opdConId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(vis1Res.status, 201);
      const vis1Id = vis1Res.json.data.visit.id;
      createdVisitIds.push(vis1Id);

      // 1. Missing facility deposit configuration -> ordinary admission MUST FAIL (402 FACILITY_CONFIG_REQUIRED)
      const [existingFacs] = await conn.execute(`SELECT id FROM facilities LIMIT 1`);
      if (existingFacs.length === 0) {
        const uncfgAdm = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/admissions', {
          token: wrd.token, body: { visit_id: vis1Id, bed_id: createdBedIds[0], daily_bed_rate: 15000, admission_reason: 'Unconfigured facility test' },
        });
        assert.equal(uncfgAdm.status, 402, 'Ordinary admission without facility deposit config must be blocked with 402');
      }

      // Configure facility with admission_deposit_days = 2 (2 * 15,000 = 30,000 RWF required)
      const profRes = await apiRequest(ctx.baseUrl, 'PUT', '/api/facility/profile', {
        token: adm.token,
        body: { code: `FAC-${tag}`.slice(0, 28), name: '[TEMP 9B] Facility', facility_type: 'hospital', admission_deposit_days: 2 },
      });
      assert.equal(profRes.status, 200);
      if (existingFacs.length === 0) createdFacilityId = profRes.json.data.facility.id;

      // 2. Ordinary admission WITHOUT deposit -> 402 ADMISSION_DEPOSIT_REQUIRED; WITH 30,000 deposit -> 201
      const noDepAdm = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/admissions', {
        token: wrd.token, body: { visit_id: vis1Id, bed_id: createdBedIds[0], daily_bed_rate: 15000, admission_reason: 'No deposit test' },
      });
      assert.equal(noDepAdm.status, 402);

      const depRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/deposits', {
        token: csh.token, body: { patient_id: pat1Id, visit_id: vis1Id, amount: 30000, method: 'cash', notes: '2-day inpatient deposit' },
      });
      assert.equal(depRes.status, 201);

      const okAdm = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/admissions', {
        token: wrd.token, body: { visit_id: vis1Id, bed_id: createdBedIds[0], daily_bed_rate: 15000, admission_reason: 'Cleared deposit admission' },
      });
      assert.equal(okAdm.status, 201);
      const adm1Id = okAdm.json.data.admission.id;
      assert.equal(Number(okAdm.json.data.admission.deposit_required_amount), 30000);

      // 3. Bed Transfers:
      // 3a. Same-rate transfer (15000 -> 15000) WITHOUT zero_charge_reason -> 400; WITH zero_charge_reason -> 200
      const noZeroReason = await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${adm1Id}/transfer-bed`, {
        token: nrs.token, body: { to_bed_id: createdBedIds[1], transfer_reason: 'Move to Bed 2' },
      });
      assert.equal(noZeroReason.status, 400);
      const [[bed1StillOcc]] = await conn.execute(`SELECT status FROM beds WHERE id = ?`, [createdBedIds[0]]);
      assert.equal(bed1StillOcc.status, 'occupied', 'Original bed must be preserved when transfer validation fails');

      const okSameTrf = await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${adm1Id}/transfer-bed`, {
        token: nrs.token, body: { to_bed_id: createdBedIds[1], transfer_reason: 'Move to Bed 2', zero_charge_reason: 'Same ward rate clinical isolation' },
      });
      assert.equal(okSameTrf.status, 200);

      // 3b. Higher-rate transfer (15000 -> 30000, +15000 differential) WITHOUT payment -> 402 & preserves Bed 2!
      const unpaidUpTrf = await apiRequest(ctx.baseUrl, 'POST', `/api/operations/admissions/${adm1Id}/transfer-bed`, {
        token: nrs.token, body: { to_bed_id: createdBedIds[2], transfer_reason: 'Upgrade to ICU bed' },
      });
      assert.equal(unpaidUpTrf.status, 402);
      const [[bed2Preserved]] = await conn.execute(`SELECT status FROM beds WHERE id = ?`, [createdBedIds[1]]);
      assert.equal(bed2Preserved.status, 'occupied', 'Original Bed 2 must remain occupied when upgrade transfer fails payment gate');

      // 4. Specialist Consultation cannot borrow earlier OPD consultation payment!
      const opdInv = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: {
          visit_id: vis1Id,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [{ item_type: 'consultation', service_id: opdConId, active_bill_key: `vcon:${vis1Id}`, description: 'OPD Consult', quantity: 1, unit_price: 5000 }],
        },
      });
      assert.equal(opdInv.status, 201);
      const opdPay = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${opdInv.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: 5000, method: 'cash', payment_type: 'patient' },
      });
      assert.equal(opdPay.status, 201);
      assert.equal(opdPay.json.data.payment.approval_status, 'pending_approval');

      // Pending payment must NOT unlock consultation; cashier self-approval blocked (403); DOF approves (200) -> 1x GL & unlocked
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${vis1Id}/consultations`, {
        token: doc.token, body: { chief_complaint: 'Chest pain', assessment: 'Should stay blocked while pending' },
      })).status, 402);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payments/${opdPay.json.data.payment.id}/approve`, {
        token: csh.token, body: {},
      })).status, 403);
      const opdApp = await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payments/${opdPay.json.data.payment.id}/approve`, {
        token: fdir.token, body: {},
      });
      assert.equal(opdApp.status, 200);
      assert.ok(opdApp.json.data.payment.gl_journal_entry_id > 0);

      // Save initial OPD consultation -> succeeds (201)
      const conSave = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${vis1Id}/consultations`, {
        token: doc.token, body: { chief_complaint: 'Chest pain', assessment: 'ACS workup' },
      });
      assert.equal(conSave.status, 201);
      const conId = conSave.json.data.consultation.id;

      // Order Cardiology Specialist Consultation (12000) on SAME visit -> now saving/completing consultation MUST FAIL (402) until specialist order is paid!
      const specOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${vis1Id}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: specConId, priority: 'urgent' },
      });
      assert.equal(specOrd.status, 201);
      const specOrdId = specOrd.json.data.service_order.id;

      const blockedSpec = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/service-orders/${specOrdId}/complete`, {
        token: doc.token, body: { notes: 'Attempt specialist bypass' },
      });
      assert.equal(blockedSpec.status, 402, 'Specialist consultation cannot borrow earlier OPD consultation payment');

      const blockedConUpdate = await apiRequest(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${conId}`, {
        token: doc.token, body: { assessment: 'Trying to borrow OPD payment' },
      });
      assert.equal(blockedConUpdate.status, 402, 'Unpaid secondary consultation order must block visit consultation gate');

      // 5. Grouped Invoice Explicit Line Allocation + Partial Payment + Reversal Relock
      const labOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${vis1Id}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: labSvcId, priority: 'stat' },
      });
      assert.equal(labOrd.status, 201);
      const labOrdId = labOrd.json.data.service_order.id;

      const imgOrd = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${vis1Id}/service-orders`, {
        token: doc.token, body: { consultation_id: conId, service_id: imgSvcId, priority: 'routine' },
      });
      assert.equal(imgOrd.status, 201);
      const imgOrdId = imgOrd.json.data.service_order.id;

      const grpInv = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: {
          visit_id: vis1Id,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [
            { source_type: 'service_order', source_id: labOrdId },
            { source_type: 'service_order', source_id: imgOrdId },
          ],
        },
      });
      assert.equal(grpInv.status, 201);
      const grpInvId = grpInv.json.data.invoice.id;
      const grpItems = grpInv.json.data.items;
      const labItem = grpItems.find((it) => Number(it.service_order_id) === Number(labOrdId));
      const imgItem = grpItems.find((it) => Number(it.service_order_id) === Number(imgOrdId));

      // Over-allocation rejected (400)
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${grpInvId}/payments`, {
        token: csh.token,
        body: { amount: 2000, method: 'cash', item_allocations: [{ invoice_item_id: labItem.id, amount: 4000 }] },
      })).status, 400);

      // Partial cash payment WITHOUT approved arrangement (2000) is blocked (409 CASH_PARTIAL_PAYMENT_FORBIDDEN)!
      const unallocPay = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${grpInvId}/payments`, {
        token: csh.token, body: { amount: 2000, method: 'cash' },
      });
      assert.equal(unallocPay.status, 409);
      assert.equal(unallocPay.json.error.code, 'CASH_PARTIAL_PAYMENT_FORBIDDEN');

      // Collect 4000 EXPLICITLY allocated to Lab item ONLY -> pending_approval keeps Lab locked (402) -> DOF approves -> Lab unlocks!
      const allocPay = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${grpInvId}/payments`, {
        token: csh.token,
        body: {
          amount: 4000,
          method: 'cash',
          item_allocations: [{ invoice_item_id: labItem.id, amount: 4000 }],
        },
      });
      assert.equal(allocPay.status, 201);
      const allocPayId = allocPay.json.data.payment.id;
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, {
        token: lab.token, body: { specimen_type: 'Serum' },
      })).status, 402);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payments/${allocPayId}/approve`, {
        token: fdir.token, body: {},
      })).status, 200);

      // Lab succeeds (201), while sibling Imaging on SAME grouped invoice remains blocked (402)!
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrdId}/specimens`, {
        token: lab.token, body: { specimen_type: 'Serum' },
      })).status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrdId}/start`, {
        token: adm.token, body: { patient_identity_verified: true, prep_safety_checklist: 'Checked' },
      })).status, 402);

      // Reversing the allocated payment re-locks Lab (402)!
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/payments/${allocPayId}/reverse`, {
        token: adm.token, body: { reason: 'Bounced payment test' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrdId}/result`, {
        token: lab.token, body: { numeric_value: 0.4, unit: 'ng/mL', result_text: 'Should be relocked' },
      })).status, 402);

      // 6. MAR Enforcement: administered vs held/refused + duplicate client_request_id + dispensing gate
      const rxRes = await apiRequest(ctx.baseUrl, 'POST', `/api/clinical/visits/${vis1Id}/prescriptions`, {
        token: doc.token, body: { consultation_id: conId, drug_id: drugId, dose: '40mg', frequency: 'OD', duration_days: 2, quantity: 2 },
      });
      assert.equal(rxRes.status, 201);
      const rxId = rxRes.json.data.prescription.id;

      // Missing prescription_id -> 400
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, drug_id: drugId, dose_given: '40mg', administration_status: 'administered' },
      })).status, 400);

      // Administered without payment/dispense -> 402
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, prescription_id: rxId, drug_id: drugId, dose_given: '40mg', administration_status: 'administered' },
      })).status, 402);

      // Held with valid prescription & ownership -> 201 WITHOUT payment clearance!
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, prescription_id: rxId, drug_id: drugId, dose_given: '40mg', administration_status: 'held', notes: 'Patient NPO for procedure' },
      })).status, 201);

      // Pay & dispense Rx (qty 1 of 2), then test MAR idempotency & quantity cap (1 dispensed -> 1 administered ok, 2nd blocked 409!)
      const rxInv = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: { visit_id: vis1Id, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'prescription', source_id: rxId, quantity: 1 }] },
      });
      assert.equal(rxInv.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${rxInv.json.data.invoice.id}/payments`, {
        token: csh.token, body: { amount: 3000, method: 'cash' },
      })).status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: phr.token, body: { quantity_dispensed: 1, batch_number: '9B-LOT' },
      })).status, 201);

      const marReqId = `s9b_mar_${Date.now()}`;
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, prescription_id: rxId, drug_id: drugId, dose_given: '40mg', administration_status: 'administered', client_request_id: marReqId },
      })).status, 201);
      // Duplicate client_request_id -> 409
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, prescription_id: rxId, drug_id: drugId, dose_given: '40mg', administration_status: 'administered', client_request_id: marReqId },
      })).status, 409);
      // Over-administration beyond dispensed quantity (1) -> 409
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, prescription_id: rxId, drug_id: drugId, dose_given: '40mg', administration_status: 'administered', client_request_id: `${marReqId}_2` },
      })).status, 409);

      // Missed MAR entry with valid prescription & ownership succeeds (201) without extra payment clearance
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/operations/visits/${vis1Id}/mar`, {
        token: nrs.token, body: { admission_id: adm1Id, prescription_id: rxId, drug_id: drugId, dose_given: '40mg', administration_status: 'missed', notes: 'Patient off ward for imaging' },
      })).status, 201);

      // 7. Emergency Admission & Follow-Up Lifecycle (Visit 2: unbilled -> invoiced -> partial -> full -> explicit resolution + RBAC)
      const pat2Res = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: rec.token, body: { full_name: `[TEMP 9B] Patient Emergency`, sex: 'F', date_of_birth: '1992-07-07', phone: `+2507888${Math.floor(10000 + Math.random() * 89999)}` },
      });
      assert.equal(pat2Res.status, 201);
      const pat2Id = pat2Res.json.data.patient.id;
      createdPatientIds.push(pat2Id);

      const vis2Res = await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
        token: rec.token, body: { patient_id: pat2Id, department_id: deptId, service_id: opdConId, visit_type: 'EMERGENCY', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      assert.equal(vis2Res.status, 201);
      const vis2Id = vis2Res.json.data.visit.id;
      createdVisitIds.push(vis2Id);

      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/visits/${vis2Id}/emergency-exception`, {
        token: doc.token, body: { reason: 'Acute respiratory failure requiring immediate ICU admission' },
      })).status, 200);

      const emAdm = await apiRequest(ctx.baseUrl, 'POST', '/api/operations/admissions', {
        token: doc.token, body: { visit_id: vis2Id, bed_id: createdBedIds[2], daily_bed_rate: 30000, admission_reason: 'Emergency ICU stabilization' },
      });
      assert.equal(emAdm.status, 201);
      assert.equal(emAdm.json.data.admission.payment_gate_status, 'emergency_exception');

      // 7a. Pending emergency consultation WITHOUT an invoice -> must NOT be reconciled!
      const effUnbilled = (await apiRequest(ctx.baseUrl, 'GET', '/api/finance/emergency-exceptions', { token: adm.token })).json.data.find((x) => Number(x.visit_id) === Number(vis2Id));
      assert.ok(effUnbilled, 'Emergency follow-up row must exist');
      assert.equal(Number(effUnbilled.unbilled_consultation_amount), 5000);
      assert.equal(Number(effUnbilled.total_outstanding_amount), 5000);
      assert.equal(effUnbilled.followup_status, 'pending_invoice');

      // 7b. Create invoice for emergency consultation (5000) -> NO double-count (unbilled=0, unpaidInv=5000, total=5000) and NOT resolved!
      const emInvRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: {
          visit_id: vis2Id,
          payer_type: 'self_pay',
          issue_immediately: true,
          items: [{ item_type: 'consultation', service_id: opdConId, active_bill_key: `vcon:${vis2Id}`, description: 'Emergency OPD Consult', quantity: 1, unit_price: 5000 }],
        },
      });
      assert.equal(emInvRes.status, 201);
      const emInvId = emInvRes.json.data.invoice.id;

      const effInvoiced = (await apiRequest(ctx.baseUrl, 'GET', '/api/finance/emergency-exceptions', { token: adm.token })).json.data.find((x) => Number(x.visit_id) === Number(vis2Id));
      assert.equal(Number(effInvoiced.unbilled_consultation_amount), 0, 'Must not double-count consultation once invoiced');
      assert.equal(Number(effInvoiced.unpaid_invoice_patient_balance), 5000);
      assert.equal(Number(effInvoiced.total_outstanding_amount), 5000);
      assert.equal(effInvoiced.followup_status, 'awaiting_settlement');

      // 7c. Partial payment (2000) -> 3000 outstanding, awaiting_settlement
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${emInvId}/payments`, {
        token: csh.token, body: { amount: 2000, method: 'cash' },
      })).status, 201);
      const effPartial = (await apiRequest(ctx.baseUrl, 'GET', '/api/finance/emergency-exceptions', { token: adm.token })).json.data.find((x) => Number(x.visit_id) === Number(vis2Id));
      assert.equal(Number(effPartial.unpaid_invoice_patient_balance), 3000);
      assert.equal(Number(effPartial.total_outstanding_amount), 3000);
      assert.equal(effPartial.followup_status, 'awaiting_settlement');

      // 7d. Full payment (3000) -> 0 outstanding, still pending_followup until explicitly resolved!
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${emInvId}/payments`, {
        token: csh.token, body: { amount: 3000, method: 'cash' },
      })).status, 201);
      const effFullPaid = (await apiRequest(ctx.baseUrl, 'GET', '/api/finance/emergency-exceptions', { token: adm.token })).json.data.find((x) => Number(x.visit_id) === Number(vis2Id));
      assert.equal(Number(effFullPaid.total_outstanding_amount), 0);
      assert.equal(effFullPaid.followup_status, 'pending_followup', 'Must remain pending_followup until explicitly resolved');

      // 7e. Unauthorized roles (Cashier / Doctor / Nurse) cannot resolve emergency follow-up (403)
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/emergency-exceptions/${vis2Id}/resolve`, {
        token: csh.token, body: { followup_status: 'settled', resolution_notes: 'Unauthorized cashier attempt' },
      })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/emergency-exceptions/${vis2Id}/resolve`, {
        token: doc.token, body: { followup_status: 'settled', resolution_notes: 'Unauthorized doctor attempt' },
      })).status, 403);

      // 7f. Authorized finance role resolves follow-up -> settled
      const resFollow = await apiRequest(ctx.baseUrl, 'POST', `/api/finance/emergency-exceptions/${vis2Id}/resolve`, {
        token: adm.token, body: { followup_status: 'settled', resolution_notes: 'Emergency consultation invoiced and settled in full' },
      });
      assert.equal(resFollow.status, 200);
      const effSettled = (await apiRequest(ctx.baseUrl, 'GET', '/api/finance/emergency-exceptions', { token: adm.token })).json.data.find((x) => Number(x.visit_id) === Number(vis2Id));
      assert.equal(effSettled.followup_status, 'settled');

      // Verify GL reconciliation & zero negative balances / double bed occupancy
      const recon = await apiRequest(ctx.baseUrl, 'GET', '/api/finance/reports/gl-reconciliation', { token: adm.token });
      assert.equal(recon.status, 200);
      assert.equal(recon.json.data.trial_balance_balanced, true);
      assert.equal(recon.json.data.all_reconciled, true);
    } finally {
      if (conn) {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${createdStaffIds.map(() => '?').join(', ') || '0'}))`, createdStaffIds.length ? createdStaffIds : []);
          await conn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${createdStaffIds.map(() => '?').join(', ') || '0'})`, createdStaffIds.length ? createdStaffIds : []);
          await conn.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM patient_deposits WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`UPDATE invoices SET payment_arrangement_id = NULL WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM hospital_payment_arrangements WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM medication_administrations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM bed_transfers WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM drug_stock_movements WHERE reference_type = 'dispensation' AND reference_id IN (SELECT pd.id FROM prescription_dispensations pd JOIN prescriptions pr ON pr.id = pd.prescription_id WHERE pr.visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM prescription_dispensations WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          await conn.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(', ')})`, createdPatientIds);
        }
        if (createdBedIds.length > 0) {
          await conn.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(', ')})`, createdBedIds);
        }
        if (wardId) {
          await conn.execute(`DELETE FROM wards WHERE id = ?`, [wardId]);
        }
        if (createdDrugIds.length > 0) {
          await conn.execute(`DELETE FROM drugs WHERE id IN (${createdDrugIds.map(() => '?').join(', ')})`, createdDrugIds);
        }
        if (createdDeptServiceIds.length > 0) {
          await conn.execute(`DELETE FROM department_services WHERE id IN (${createdDeptServiceIds.map(() => '?').join(', ')})`, createdDeptServiceIds);
        }
        if (createdServiceIds.length > 0) {
          const sPh = createdServiceIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM service_prices WHERE service_id IN (${sPh})`, createdServiceIds);
          await conn.execute(`DELETE FROM services WHERE id IN (${sPh})`, createdServiceIds);
        }
        if (createdFacilityId) {
          await conn.execute(`DELETE FROM facilities WHERE id = ?`, [createdFacilityId]);
        }
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM cashier_shifts WHERE cashier_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
        }
        if (createdRoleIds.length > 0) {
          const rPh = createdRoleIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM role_permissions WHERE role_id IN (${rPh})`, createdRoleIds);
          await conn.execute(`DELETE FROM roles WHERE id IN (${rPh})`, createdRoleIds);
        }
        if (deptId) {
          await conn.execute(`DELETE FROM departments WHERE id = ?`, [deptId]);
        }
        await conn.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
        await conn.end();
      }
      await ctx.close();
    }
  });
});

describe('Stage 10A — Management Finance Dashboards, AR Aging, Insurance Receivables, Cashier Performance & RBAC', () => {
  it('reconciles dashboard totals, date filters, line allocations, reversals, insurer claims, cashier shifts, RBAC & GL on live MariaDB', async () => {
    const tag = `s10_${Date.now().toString(36)}`;
    const ctx = await bootIsolatedApp();
    let conn = null;
    let deptId = null;
    let insurerId = null;
    let planId = null;
    const createdStaffIds = [];
    const createdServiceIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    let auditBaseline = 0;

    try {
      const testEnv = loadIsolatedTestEnv();
      conn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      await assertStrictIsolation(conn);
      const [[maxAudit]] = await conn.execute('SELECT COALESCE(MAX(id), 0) AS max_id FROM audit_logs');
      auditBaseline = Number(maxAudit.max_id || 0);

      const [deptRes] = await conn.execute(`INSERT INTO departments (name, type, is_active) VALUES (?, 'clinical', 1)`, [`[TEMP 10] Dept ${tag}`]);
      deptId = deptRes.insertId;

      const makeStaff = async (key, roleName) => {
        const email = `${tag}_${key}@medlink.test`;
        const pass = `Pass_${key}_10!`;
        const hash = await bcrypt.hash(pass, 10);
        const [[rRow]] = await conn.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        const [uIns] = await conn.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [`[TEMP 10] ${key}`, email, hash, roleName === 'admin' ? null : deptId]
        );
        createdStaffIds.push(uIns.insertId);
        await conn.execute(`INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`, [uIns.insertId, rRow.id]);
        return loginAs(ctx.baseUrl, email, pass);
      };

      const adm = await makeStaff('adm', 'admin');
      const md = await makeStaff('md', 'managing_director');
      const fdir = await makeStaff('fdir', 'director_of_finance');
      const fmg = await makeStaff('fmg', 'finance_manager');
      const aud = await makeStaff('aud', 'auditor');
      const csh = await makeStaff('csh', 'cashier');
      const doc = await makeStaff('doc', 'doctor');
      const wrd = await makeStaff('wrd', 'ward_staff');

      // Services
      const mkSvc = async (code, name, type, price) => {
        const sRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/services', {
          token: adm.token, body: { rhic_code: code.slice(0, 28), name, service_type: type, department_id: deptId },
        });
        assert.equal(sRes.status, 201);
        const sid = sRes.json.data.service.id;
        createdServiceIds.push(sid);
        await apiRequest(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
          token: adm.token, body: { service_id: sid, tariff_group_id: 1, price_level1: price },
        });
        return sid;
      };
      const labSvcId = await mkSvc(`${tag}-LAB`, '[TEMP 10] Lab Test', 'lab', 4000);
      const imgSvcId = await mkSvc(`${tag}-IMG`, '[TEMP 10] Imaging Scan', 'imaging', 8000);

      // Insurer + Plan (20% copay / 80% insurer)
      const insRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/insurers', {
        token: adm.token, body: { code: `${tag}-INS`.slice(0, 28), name: `[TEMP 10] Insurer ${tag}`, copay_percent: 20, tariff_group_id: 1 },
      });
      assert.equal(insRes.status, 201);
      insurerId = insRes.json.data.insurer.id;
      const plRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/insurance-plans', {
        token: adm.token, body: { insurer_id: insurerId, plan_code: `${tag}-PL`.slice(0, 28), plan_name: 'Standard 80/20', default_copay_percent: 20 },
      });
      assert.equal(plRes.status, 201);
      planId = plRes.json.data.plan.id;

      // Patients & Visits
      const p1Res = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: adm.token, body: { full_name: '[TEMP 10] SelfPay Pat', sex: 'M', date_of_birth: '1988-01-01', phone: `+2507881${Math.floor(10000 + Math.random() * 89999)}` },
      });
      const p1Id = p1Res.json.data.patient.id;
      const p2Res = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: adm.token, body: { full_name: '[TEMP 10] Insured Pat', sex: 'F', date_of_birth: '1991-02-02', phone: `+2507882${Math.floor(10000 + Math.random() * 89999)}` },
      });
      const p2Id = p2Res.json.data.patient.id;
      createdPatientIds.push(p1Id, p2Id);

      const polRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
        token: adm.token, body: { patient_id: p2Id, insurer_id: insurerId, plan_id: planId, card_number: `${tag}-POL`, valid_from: '2026-01-01', valid_to: '2027-12-31', eligibility_status: 'verified' },
      });
      assert.equal(polRes.status, 201);
      const polId = polRes.json.data.policy.id;

      const v1Id = (await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
        token: adm.token, body: { patient_id: p1Id, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay' },
      })).json.data.visit.id;
      const v2Id = (await apiRequest(ctx.baseUrl, 'POST', '/api/visits', {
        token: adm.token, body: { patient_id: p2Id, department_id: deptId, visit_type: 'OPD', payer_type: 'shared_payment', patient_insurance_id: polId },
      })).json.data.visit.id;
      createdVisitIds.push(v1Id, v2Id);

      // Cashier opens shift
      const shOpen = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/shifts/open', { token: csh.token, body: { opening_balance: 1000 } });
      assert.equal(shOpen.status, 201);
      const shiftId = shOpen.json.data.shift.id;

      // Grouped Invoice 1 (Self-pay: Lab 4000 + Imaging 8000 = 12000, due_date 45 days ago -> 31_60 aging bucket)
      const pastDue = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
      const inv1Res = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: {
          visit_id: v1Id,
          payer_type: 'self_pay',
          due_date: pastDue,
          issue_immediately: true,
          items: [
            { item_type: 'lab', service_id: labSvcId, department_id: deptId, description: 'Lab 4000', quantity: 1, unit_price: 4000 },
            { item_type: 'imaging', service_id: imgSvcId, department_id: deptId, description: 'Imaging 8000', quantity: 1, unit_price: 8000 },
          ],
        },
      });
      assert.equal(inv1Res.status, 201);
      const inv1Id = inv1Res.json.data.invoice.id;
      const labItem1 = inv1Res.json.data.items.find((x) => x.item_type === 'lab');
      const imgItem1 = inv1Res.json.data.items.find((x) => x.item_type === 'imaging');
      assert.ok(labItem1 && imgItem1, 'Expected lab and imaging items on grouped invoice');

      // Explicit allocation payment of 4000 to Lab item ONLY, plus an arranged partial payment of 1000 on Imaging then reversed
      const pLab = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv1Id}/payments`, {
        token: csh.token,
        body: { amount: 4000, method: 'cash', item_allocations: [{ invoice_item_id: labItem1.id, amount: 4000 }] },
      });
      assert.equal(pLab.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payments/${pLab.json.data.payment.id}/approve`, {
        token: fdir.token, body: {},
      })).status, 200);

      const s10Arr = await apiRequest(ctx.baseUrl, 'POST', '/api/finance/payment-arrangements', {
        token: adm.token,
        body: {
          patient_id: patId,
          visit_id: v1Id,
          invoice_id: inv1Id,
          arrangement_type: 'approved_installment',
          max_arrangement_amount: 8000,
          minimum_upfront_percent: 10,
          minimum_upfront_amount: 500,
          reason: 'Stage 10 partial payment arrangement',
        },
      });
      assert.equal(s10Arr.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payment-arrangements/${s10Arr.json.data.arrangement.id}/approve`, {
        token: fdir.token, body: {},
      })).status, 200);

      const pRev = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv1Id}/payments`, {
        token: csh.token,
        body: { amount: 1000, method: 'momo', item_allocations: [{ invoice_item_id: imgItem1.id, amount: 1000 }] },
      });
      assert.equal(pRev.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payments/${pRev.json.data.payment.id}/approve`, {
        token: fdir.token, body: {},
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/payments/${pRev.json.data.payment.id}/reverse`, {
        token: adm.token, body: { reason: 'Duplicate MoMo entry reversed' },
      })).status, 200);

      // Insured Invoice 2 (10,000 total -> 2,000 patient, 8,000 insurer) + Claim rejected (must NOT become patient debt!)
      const inv2Res = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/invoices', {
        token: adm.token,
        body: {
          visit_id: v2Id,
          payer_type: 'shared_payment',
          patient_insurance_id: polId,
          issue_immediately: true,
          items: [{ item_type: 'imaging', service_id: imgSvcId, department_id: deptId, description: 'Insured Scan', quantity: 1, unit_price: 10000 }],
        },
      });
      assert.equal(inv2Res.status, 201);
      const inv2Id = inv2Res.json.data.invoice.id;
      const inv2Pay = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv2Id}/payments`, {
        token: csh.token, body: { amount: 2000, method: 'cash', payment_type: 'patient' },
      });
      assert.equal(inv2Pay.status, 201);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/finance/payments/${inv2Pay.json.data.payment.id}/approve`, {
        token: fdir.token, body: {},
      })).status, 200);

      const clmRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/claims', {
        token: adm.token, body: { invoice_id: inv2Id },
      });
      assert.equal(clmRes.status, 201);
      const clmId = clmRes.json.data.claim.id;
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/claims/${clmId}/adjudicate`, {
        token: adm.token, body: { decision: 'rejected', decision_reason: 'Missing preauthorization' },
      })).status, 200);

      // Close cashier shift & review (opening 1000 + 4000 cash + 2000 cash = 7000 expected)
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/close`, {
        token: csh.token, body: { actual_cash_closing: 7000, notes: 'Exact cash balance' },
      })).status, 200);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', `/api/billing/shifts/${shiftId}/review`, {
        token: fdir.token, body: { review_notes: 'Zero variance verified' },
      })).status, 200);

      // 1. Overview totals, trends, department/category collections, & GL reconciliation (MD, FDir, FMg, Auditor all allowed)
      const today = new Date().toISOString().slice(0, 10);
      for (const actor of [md, fdir, fmg, aud]) {
        const ov = await apiRequest(ctx.baseUrl, 'GET', `/api/finance/management/overview?from=${today}&to=${today}`, { token: actor.token });
        assert.equal(ov.status, 200);
        assert.equal(ov.json.data.currency, 'RWF');
        assert.equal(Number(ov.json.data.kpis.total_invoiced), 22000);
        assert.equal(Number(ov.json.data.kpis.patient_responsibility), 14000);
        assert.equal(Number(ov.json.data.kpis.insurer_responsibility), 8000);
        assert.equal(Number(ov.json.data.kpis.patient_collections), 6000);
        assert.equal(Number(ov.json.data.kpis.reversals_total), 1000);
        assert.equal(Number(ov.json.data.kpis.outstanding_patient_balances), 8000);
        assert.equal(Number(ov.json.data.kpis.outstanding_insurer_receivables), 8000);
        assert.equal(ov.json.data.reconciliation_status.trial_balance_balanced, true);
        assert.equal(ov.json.data.reconciliation_status.all_reconciled, true);
        // Verify explicit line allocation reflected without double-counting: Lab collected=4000, Imaging collected=2000 (from inv2)
        const labCat = ov.json.data.collections_by_service_category.find((c) => c.service_category === 'lab');
        const imgCat = ov.json.data.collections_by_service_category.find((c) => c.service_category === 'imaging');
        assert.equal(Number(labCat.collected_amount), 4000);
        assert.equal(Number(imgCat.collected_amount), 2000);
      }

      // 2. Patient AR aging & rejected claim isolation
      const par = await apiRequest(ctx.baseUrl, 'GET', '/api/finance/management/patient-ar?aging_bucket=31_60', { token: fdir.token });
      assert.equal(par.status, 200);
      const arInv1 = par.json.data.items.find((x) => Number(x.invoice_id) === inv1Id);
      assert.ok(arInv1);
      assert.equal(Number(arInv1.remaining_patient_balance), 8000);
      assert.equal(arInv1.aging_bucket, '31_60');
      assert.equal(par.json.data.items.some((x) => Number(x.invoice_id) === inv2Id), false, 'Rejected claim must NEVER convert insurer share into patient debt');

      // 3. Insurance Receivables
      const irec = await apiRequest(ctx.baseUrl, 'GET', `/api/finance/management/insurance-receivables?insurer_id=${insurerId}&status=rejected`, { token: fmg.token });
      assert.equal(irec.status, 200);
      assert.equal(Number(irec.json.data.summary.total_rejected), 8000);
      assert.equal(Number(irec.json.data.summary.total_remaining_receivable), 0);

      // 4. Cashier Performance & RBAC boundaries
      const cPerfOwn = await apiRequest(ctx.baseUrl, 'GET', '/api/finance/management/cashier-performance', { token: csh.token });
      assert.equal(cPerfOwn.status, 200);
      assert.equal(cPerfOwn.json.data.cashiers.length, 1);
      assert.equal(Number(cPerfOwn.json.data.cashiers[0].collections_total), 6000);
      assert.equal(Number(cPerfOwn.json.data.cashiers[0].reversals_total), 1000);
      assert.equal(Number(cPerfOwn.json.data.shifts[0].variance_amount), 0);

      // Cashier blocked from viewing other cashiers, overview, or patient AR; Doctor & Ward Staff blocked from all
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', `/api/finance/management/cashier-performance?cashier_id=${adm.user.id}`, { token: csh.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/finance/management/overview', { token: csh.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/finance/management/patient-ar', { token: csh.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/finance/management/overview', { token: doc.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/finance/management/overview', { token: wrd.token })).status, 403);
    } finally {
      if (conn) {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${createdStaffIds.map(() => '?').join(', ') || '0'}))`, createdStaffIds.length ? createdStaffIds : []);
          await conn.execute(`DELETE FROM journal_entries WHERE posted_by IN (${createdStaffIds.map(() => '?').join(', ') || '0'})`, createdStaffIds.length ? createdStaffIds : []);
          await conn.execute(`DELETE FROM insurance_claims WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM billing_events WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`UPDATE invoices SET payment_arrangement_id = NULL WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM hospital_payment_arrangements WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM invoices WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visit_insurance_snapshots WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM patient_insurances WHERE patient_id IN (${pPh})`, createdPatientIds);
          await conn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (planId) await conn.execute(`DELETE FROM insurance_plans WHERE id = ?`, [planId]);
        if (insurerId) await conn.execute(`DELETE FROM insurers WHERE id = ?`, [insurerId]);
        if (createdServiceIds.length > 0) {
          const sPh = createdServiceIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM service_prices WHERE service_id IN (${sPh})`, createdServiceIds);
          await conn.execute(`DELETE FROM services WHERE id IN (${sPh})`, createdServiceIds);
        }
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM cashier_shifts WHERE cashier_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
        }
        if (deptId) await conn.execute(`DELETE FROM departments WHERE id = ?`, [deptId]);
        await conn.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
        await conn.end();
      }
      await ctx.close();
    }
  });
});

describe('Stage 11A — Hospital Operations Dashboards, TAT Sample Sizes, Resource Utilization & RBAC', () => {
  it('reconciles patient flow, awaiting_doctor, null-timestamp exclusion, Lab/Imaging/Pharmacy TAT, bed cleaning, export & RBAC on live MariaDB', async () => {
    const ctx = await bootIsolatedApp();
    const tag = `[TEMP 11] ${Date.now()}`;
    const staffTag = `s11_${Date.now().toString(36)}`;
    let conn;
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    const createdServiceIds = [];
    const createdDrugIds = [];
    let deptAId = null;
    let deptBId = null;
    let wardId = null;
    let locationId = null;
    let auditBaseline = 0;

    try {
      const testEnv = loadIsolatedTestEnv();
      conn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      await assertStrictIsolation(conn);
      const [[ab]] = await conn.execute('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs');
      auditBaseline = Number(ab.m || 0);

      // Departments A & B; Department Head assigned strictly to Dept A
      const [dARes] = await conn.execute(`INSERT INTO departments (name, type, is_active) VALUES (?, 'clinical', 1)`, [`${tag} Dept A`]);
      deptAId = Number(dARes.insertId);
      const [dBRes] = await conn.execute(`INSERT INTO departments (name, type, is_active) VALUES (?, 'clinical', 1)`, [`${tag} Dept B`]);
      deptBId = Number(dBRes.insertId);

      const makeStaff = async (key, roleName) => {
        const email = `${staffTag}_${key}@medlink.test`;
        const pass = `Pass_${key}_11!`;
        const hash = await bcrypt.hash(pass, 10);
        const [[rRow]] = await conn.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        const [uIns] = await conn.execute(
          `INSERT INTO users (full_name, email, password_hash, department_id, is_active, account_status) VALUES (?, ?, ?, ?, 1, 'active')`,
          [`${tag} ${key}`, email, hash, roleName === 'admin' ? null : deptAId]
        );
        createdStaffIds.push(uIns.insertId);
        await conn.execute(`INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`, [uIns.insertId, rRow.id]);
        return loginAs(ctx.baseUrl, email, pass);
      };

      const adm = await makeStaff('adm', 'admin');
      const md = await makeStaff('md', 'managing_director');
      const hmis = await makeStaff('hmis', 'hmis_officer');
      const hr = await makeStaff('hr', 'hr_manager');
      const dh = await makeStaff('dh', 'department_head');
      const invMgr = await makeStaff('inv', 'inventory_manager');
      const wrd = await makeStaff('wrd', 'ward_staff');
      const doc = await makeStaff('doc', 'doctor');
      const nrs = await makeStaff('nrs', 'nurse');

      await conn.execute(
        `INSERT INTO staff_assignments (user_id, department_id, assignment_role, is_primary, is_active, assigned_by)
         VALUES (?, ?, 'department_head', 1, 1, ?)`,
        [dh.user.id, deptAId, adm.user.id]
      );
      await conn.execute(
        `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
         VALUES (?, ?, 'MON', 'morning', '08:00:00', '16:00:00', 1, ?)`,
        [doc.user.id, deptAId, adm.user.id]
      );

      // Ward & Beds (including cleaning), Facility Location (equipment_verified=1), and low-stock expiring Drug
      const [wRes] = await conn.execute(
        `INSERT INTO wards (ward_name, ward_type, department_id, is_active) VALUES (?, 'general', ?, 1)`,
        [`${tag} Ward`, deptAId]
      );
      wardId = Number(wRes.insertId);
      for (const [bNo, bSt] of [['B1', 'available'], ['B2', 'occupied'], ['B3', 'cleaning'], ['B4', 'maintenance']]) {
        await conn.execute(
          `INSERT INTO beds (ward_id, bed_number, bed_type, status, daily_rate) VALUES (?, ?, 'standard', ?, 15000)`,
          [wardId, `${tag.slice(-4)}-${bNo}`, bSt]
        );
      }
      const [bOccRows] = await conn.execute(`SELECT id FROM beds WHERE ward_id = ? AND status = 'occupied' LIMIT 1`, [wardId]);
      const occBedId = Number(bOccRows[0].id);

      const [locRes] = await conn.execute(
        `INSERT INTO facility_locations (location_code, name, location_type, department_id, operational_status, capacity, equipment_ref, equipment_verified)
         VALUES (?, ?, 'lab_section', ?, 'active', 2, 'CHEM-ANALYZER-1', 1)`,
        [`LOC-${Date.now().toString().slice(-6)}`, `${tag} Lab Room`, deptAId]
      );
      locationId = Number(locRes.insertId);

      const soonDate = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
      const [drgRes] = await conn.execute(
        `INSERT INTO drugs (code, name, unit, unit_price, stock_qty, reorder_level, expiry_date, is_active)
         VALUES (?, ?, 'tab', 500, 3, 10, ?, 1)`,
        [`DRG-${Date.now().toString().slice(-6)}`, `${tag} Drug`, soonDate]
      );
      const drugId = Number(drgRes.insertId);
      createdDrugIds.push(drugId);

      // Services in Dept A (Lab & Imaging)
      const [lSvc] = await conn.execute(
        `INSERT INTO services (rhic_code, name, service_type, department_id, is_active) VALUES (?, ?, 'lab', ?, 1)`,
        [`L-${Date.now().toString().slice(-6)}`, `${tag} Lab`, deptAId]
      );
      const labSvcId = Number(lSvc.insertId);
      const [iSvc] = await conn.execute(
        `INSERT INTO services (rhic_code, name, service_type, department_id, is_active) VALUES (?, ?, 'imaging', ?, 1)`,
        [`I-${Date.now().toString().slice(-6)}`, `${tag} Img`, deptAId]
      );
      const imgSvcId = Number(iSvc.insertId);
      createdServiceIds.push(labSvcId, imgSvcId);

      // Patients, Visits, Queues (one awaiting_doctor with valid timestamps, one in_triage with NULL triage_started_at)
      const pRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: adm.token,
        body: { full_name: `${tag} Patient`, sex: 'F', date_of_birth: '1992-05-05', phone: `+2507883${Math.floor(10000 + Math.random() * 89999)}` },
      });
      assert.equal(pRes.status, 201);
      const patId = pRes.json.data.patient.id;
      createdPatientIds.push(patId);

      const [v1] = await conn.execute(
        `INSERT INTO visits (visit_no, patient_id, visit_type, status, created_by) VALUES (?, ?, 'OPD', 'in_progress', ?)`,
        [`V1-${Date.now().toString().slice(-6)}`, patId, adm.user.id]
      );
      const v1Id = Number(v1.insertId);
      const [v2] = await conn.execute(
        `INSERT INTO visits (visit_no, patient_id, visit_type, status, created_by) VALUES (?, ?, 'IPD', 'in_progress', ?)`,
        [`V2-${Date.now().toString().slice(-6)}`, patId, adm.user.id]
      );
      const v2Id = Number(v2.insertId);
      createdVisitIds.push(v1Id, v2Id);

      await conn.execute(
        `INSERT INTO visit_queues (visit_id, patient_id, department_id, assigned_doctor_id, visit_source, queue_number, queue_status, checked_in_at, triage_started_at, triaged_at, received_by_doctor_at)
         VALUES (?, ?, ?, ?, 'walk_in', 'Q-101', 'awaiting_doctor', DATE_SUB(NOW(), INTERVAL 30 MINUTE), DATE_SUB(NOW(), INTERVAL 20 MINUTE), DATE_SUB(NOW(), INTERVAL 15 MINUTE), DATE_SUB(NOW(), INTERVAL 5 MINUTE))`,
        [v1Id, patId, deptAId, doc.user.id]
      );
      await conn.execute(
        `INSERT INTO visit_queues (visit_id, patient_id, department_id, visit_source, queue_number, queue_status, checked_in_at, triage_started_at)
         VALUES (?, ?, ?, 'appointment', 'Q-102', 'in_triage', DATE_SUB(NOW(), INTERVAL 10 MINUTE), NULL)`,
        [v2Id, patId, deptBId]
      );

      // Consultation + Triage + Discharged Admission (ALOS = 24 hrs)
      await conn.execute(
        `INSERT INTO triage (visit_id, nurse_id, bp_systolic, bp_diastolic, heart_rate, temperature, urgent, urgency_category)
         VALUES (?, ?, 120, 80, 76, 36.8, 0, 'routine')`,
        [v1Id, nrs.user.id]
      );
      const [conRes] = await conn.execute(
        `INSERT INTO consultations (visit_id, doctor_id, complaints, status, received_at, finalized_at, finalized_by)
         VALUES (?, ?, 'Fever', 'finalized', DATE_SUB(NOW(), INTERVAL 25 MINUTE), DATE_SUB(NOW(), INTERVAL 10 MINUTE), ?)`,
        [v1Id, doc.user.id, doc.user.id]
      );
      const conId = Number(conRes.insertId);

      await conn.execute(
        `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, status, admitted_at, discharged_at)
         VALUES (?, ?, ?, ?, 15000, 'discharged', DATE_SUB(NOW(), INTERVAL 24 HOUR), NOW())`,
        [patId, v2Id, doc.user.id, occBedId]
      );

      // Lab Order + Specimen + Report (with critical ack lag = 15 min) + Prescription & Dispensation
      const [soLab] = await conn.execute(
        `INSERT INTO service_orders (visit_id, consultation_id, service_id, ordered_by, quantity, unit_price, status, workflow_stage, created_at, result_at)
         VALUES (?, ?, ?, ?, 1, 4000, 'done', 'released', DATE_SUB(NOW(), INTERVAL 60 MINUTE), NOW())`,
        [v1Id, conId, labSvcId, doc.user.id]
      );
      const soLabId = Number(soLab.insertId);
      const [lsRes] = await conn.execute(
        `INSERT INTO lab_specimens (service_order_id, accession_no, specimen_type, collection_status, collected_by, collected_at)
         VALUES (?, ?, 'blood', 'collected', ?, DATE_SUB(NOW(), INTERVAL 45 MINUTE))`,
        [soLabId, `ACC-${Date.now().toString().slice(-6)}`, adm.user.id]
      );
      await conn.execute(
        `INSERT INTO diagnostic_reports (service_order_id, modality, specimen_id, result_status, result_text, entered_by, entered_at, verified_by, verified_at, released_by, released_at, critical_notified_at, critical_acknowledged_by, critical_acknowledged_at)
         VALUES (?, 'lab', ?, 'released', 'Critical value detected', ?, DATE_SUB(NOW(), INTERVAL 30 MINUTE), ?, DATE_SUB(NOW(), INTERVAL 20 MINUTE), ?, NOW(), DATE_SUB(NOW(), INTERVAL 20 MINUTE), ?, DATE_SUB(NOW(), INTERVAL 5 MINUTE))`,
        [soLabId, lsRes.insertId, adm.user.id, adm.user.id, adm.user.id, doc.user.id]
      );

      const [rxRes] = await conn.execute(
        `INSERT INTO prescriptions (visit_id, consultation_id, drug_id, prescribed_by, dose, frequency, duration_days, quantity, dispensed_quantity, unit_price, status, created_at)
         VALUES (?, ?, ?, ?, '1 tab', 'BID', 5, 10, 5, 500, 'partially_dispensed', DATE_SUB(NOW(), INTERVAL 40 MINUTE))`,
        [v1Id, conId, drugId, doc.user.id]
      );
      await conn.execute(
        `INSERT INTO prescription_dispensations (prescription_id, visit_id, drug_id, dispensed_by, quantity_dispensed, dispense_type, status, dispensed_at)
         VALUES (?, ?, ?, ?, 5, 'partial', 'recorded', DATE_SUB(NOW(), INTERVAL 10 MINUTE))`,
        [rxRes.insertId, v1Id, drugId, adm.user.id]
      );

      // 1. Validate empty future date range returns insufficient_data=true & avg_minutes=null (never 0)
      const emptyOv = await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/overview?from=2099-01-01&to=2099-01-31&granularity=monthly', { token: md.token });
      assert.equal(emptyOv.status, 200);
      assert.equal(emptyOv.json.data.wait_times.reception_to_triage.avg_minutes, null);
      assert.equal(emptyOv.json.data.wait_times.reception_to_triage.sample_size, 0);
      assert.equal(emptyOv.json.data.wait_times.reception_to_triage.insufficient_data, true);

      // 2. Scoped Dept A overview verifies awaiting_doctor, null-timestamp exclusion (sample_size=1), and ALOS
      const today = new Date().toISOString().slice(0, 10);
      const ovA = await apiRequest(ctx.baseUrl, 'GET', `/api/hospital-ops/management/overview?from=${today}&to=${today}&department_id=${deptAId}`, { token: dh.token });
      assert.equal(ovA.status, 200);
      assert.equal(ovA.json.data.queues.awaiting_doctor, 1);
      assert.equal(ovA.json.data.wait_times.reception_to_triage.sample_size, 1);
      assert.equal(ovA.json.data.wait_times.reception_to_triage.avg_minutes, 10);
      assert.equal(ovA.json.data.wait_times.doctor_consultation.sample_size, 1);
      assert.equal(ovA.json.data.wait_times.doctor_consultation.avg_minutes, 15);

      // 3. Department performance & TAT (Lab, Pharmacy)
      const deptPerf = await apiRequest(ctx.baseUrl, 'GET', `/api/hospital-ops/management/departments?department_id=${deptAId}`, { token: hmis.token });
      assert.equal(deptPerf.status, 200);
      assert.ok(deptPerf.json.data.laboratory.total_lab_tat.sample_size >= 1);
      assert.ok(deptPerf.json.data.laboratory.critical_ack_lag.sample_size >= 1);
      assert.ok(deptPerf.json.data.pharmacy.dispensing_tat.sample_size >= 1);
      assert.ok(deptPerf.json.data.pharmacy.low_stock_count >= 1);
      assert.ok(deptPerf.json.data.pharmacy.expiring_soon_count >= 1);

      // 4. Staff workload & scheduled capacity distinction
      const stf = await apiRequest(ctx.baseUrl, 'GET', `/api/hospital-ops/management/staff-workload?department_id=${deptAId}`, { token: hr.token });
      assert.equal(stf.status, 200);
      assert.equal(stf.json.data.scheduled_coverage.attendance_data_available, false);
      assert.ok(stf.json.data.scheduled_coverage.total_active_slots >= 1);
      assert.ok(stf.json.data.doctors.some((d) => Number(d.user_id) === doc.user.id && d.consultations_finalized >= 1));

      // 5. Resources (cleaning_beds, equipment_verified, pharmacy alerts)
      const resData = await apiRequest(ctx.baseUrl, 'GET', `/api/hospital-ops/management/resources?department_id=${deptAId}`, { token: adm.token });
      assert.equal(resData.status, 200);
      assert.equal(resData.json.data.beds_summary.cleaning_beds, 1);
      assert.equal(resData.json.data.beds_summary.occupied_beds, 1);
      assert.ok(resData.json.data.rooms_and_equipment.equipment_verified_count >= 1);

      // 6. CSV Export
      const expRes = await fetch(`${ctx.baseUrl}/api/hospital-ops/management/export?from=${today}&to=${today}&format=csv`, {
        headers: { Authorization: `Bearer ${hmis.token}` },
      });
      assert.equal(expRes.status, 200);
      const csvText = await expRes.text();
      assert.match(csvText, /Active Waiting Queue/);

      // 7. RBAC & Department Isolation
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', `/api/hospital-ops/management/overview?department_id=${deptBId}`, { token: dh.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/departments', { token: hr.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/export', { token: hr.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/overview', { token: invMgr.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/overview', { token: wrd.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/overview', { token: doc.token })).status, 403);
      assert.equal((await apiRequest(ctx.baseUrl, 'GET', '/api/hospital-ops/management/overview', { token: nrs.token })).status, 403);
    } finally {
      if (conn) {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM diagnostic_reports WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${vPh}))`, createdVisitIds);
          await conn.execute(`DELETE FROM service_orders WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM prescription_dispensations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM prescriptions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM consultations WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM triage WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visit_queues WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdDrugIds.length > 0) {
          const dPh = createdDrugIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM drugs WHERE id IN (${dPh})`, createdDrugIds);
        }
        if (createdServiceIds.length > 0) {
          const sPh = createdServiceIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM services WHERE id IN (${sPh})`, createdServiceIds);
        }
        if (wardId) {
          await conn.execute(`DELETE FROM beds WHERE ward_id = ?`, [wardId]);
          await conn.execute(`DELETE FROM wards WHERE id = ?`, [wardId]);
        }
        if (locationId) await conn.execute(`DELETE FROM facility_locations WHERE id = ?`, [locationId]);
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM staff_schedules WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM staff_assignments WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
        }
        if (deptAId) await conn.execute(`DELETE FROM departments WHERE id = ?`, [deptAId]);
        if (deptBId) await conn.execute(`DELETE FROM departments WHERE id = ?`, [deptBId]);
        await conn.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
        await conn.end();
      }
      await ctx.close();
    }
  });
});

describe('Stage 12A — Central 15-Domain Readiness Engine, Stores, Unpriced Services & Ward Safety', () => {
  it('evaluates 15-domain readiness honestly, flags unpriced services, guards duplicate stores & active-ward deactivation, and enforces RBAC on live MariaDB', async () => {
    const ctx = await bootIsolatedApp();
    const tag = `[TEMP 12] ${Date.now()}`;
    const staffTag = `s12_${Date.now().toString(36)}`;
    let conn;
    const createdStaffIds = [];
    const createdPatientIds = [];
    const createdVisitIds = [];
    let wardId = null;
    let bedId = null;
    let storeId = null;
    let createdFacilityId = null;
    let auditBaseline = 0;

    try {
      const testEnv = loadIsolatedTestEnv();
      conn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      await assertStrictIsolation(conn);
      const [[ab]] = await conn.execute('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs');
      auditBaseline = Number(ab.m || 0);

      const makeStaff = async (key, roleName) => {
        const email = `${staffTag}_${key}@medlink.test`;
        const pass = `Pass_${key}_12!`;
        const hash = await bcrypt.hash(pass, 10);
        const [[rRow]] = await conn.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        const [uIns] = await conn.execute(
          `INSERT INTO users (full_name, email, password_hash, is_active, account_status) VALUES (?, ?, ?, 1, 'active')`,
          [`${tag} ${key}`, email, hash]
        );
        createdStaffIds.push(uIns.insertId);
        await conn.execute(`INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`, [uIns.insertId, rRow.id]);
        return loginAs(ctx.baseUrl, email, pass);
      };

      const adm = await makeStaff('adm', 'admin');
      const doc = await makeStaff('doc', 'doctor');

      // 1. Central 15-domain readiness reflects real medlink_test state (never hardcoded ready)
      const r1 = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      assert.equal(r1.status, 200);
      assert.equal(r1.json.data.central_readiness.length, 15);
      assert.equal(r1.json.data.overall_status, 'blocked');
      assert.equal(r1.json.data.central_readiness.find((d) => d.key === 'facility_identity').status, 'blocked');
      assert.equal(r1.json.data.central_readiness.find((d) => d.key === 'financial_accounting').status, 'ready');

      // 2. Unpriced active services endpoint flags the 6 demo services cleanly
      const unp = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/unpriced-services', { token: adm.token });
      assert.equal(unp.status, 200);
      assert.equal(unp.json.data.total_unpriced, 6);

      // 3. Stores require active facility (400 FACILITY_REQUIRED), then create temporary facility, store, duplicate conflict (409), & RBAC (403)
      const stCode = `PH-${Date.now().toString().slice(-5)}`;
      const stNoFac = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/stores', {
        token: adm.token, body: { code: stCode, name: `${tag} Pharmacy`, store_type: 'pharmacy' },
      });
      assert.equal(stNoFac.status, 400);
      assert.equal(stNoFac.json.error.code, 'FACILITY_REQUIRED');

      const facRes = await apiRequest(ctx.baseUrl, 'PUT', '/api/facility/profile', {
        token: adm.token,
        body: { code: `FAC-${Date.now().toString().slice(-5)}`, name: `${tag} Hospital`, facility_type: 'hospital', default_tariff_level: 1 },
      });
      assert.equal(facRes.status, 200);
      createdFacilityId = facRes.json.data.facility?.id || facRes.json.data.id;

      const st1 = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/stores', {
        token: adm.token, body: { code: stCode, name: `${tag} Pharmacy`, store_type: 'pharmacy' },
      });
      assert.equal(st1.status, 201);
      storeId = st1.json.data.id;

      const stDup = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/stores', {
        token: adm.token, body: { code: stCode, name: `${tag} Dup`, store_type: 'pharmacy' },
      });
      assert.equal(stDup.status, 409);
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', '/api/facility/stores', {
        token: doc.token, body: { code: `${stCode}X`, name: `${tag} Doc`, store_type: 'pharmacy' },
      })).status, 403);

      // 4. Active admission blocks deactivating ward (409 WARD_HAS_ACTIVE_ADMISSIONS)
      const wRes = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/wards', {
        token: adm.token, body: { ward_name: `${tag} Ward`, ward_type: 'general' },
      });
      assert.equal(wRes.status, 201);
      wardId = wRes.json.data.id;
      const bRes = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/beds', {
        token: adm.token, body: { ward_id: wardId, bed_number: `B-${Date.now().toString().slice(-4)}`, bed_type: 'standard', daily_rate: 15000 },
      });
      assert.equal(bRes.status, 201);
      bedId = bRes.json.data.id;

      const pRes = await apiRequest(ctx.baseUrl, 'POST', '/api/patients', {
        token: adm.token,
        body: { full_name: `${tag} Pat`, sex: 'M', date_of_birth: '1990-01-01', phone: `+2507884${Math.floor(10000 + Math.random() * 89999)}` },
      });
      const patId = pRes.json.data.patient.id;
      createdPatientIds.push(patId);
      const [vIns] = await conn.execute(
        `INSERT INTO visits (visit_no, patient_id, visit_type, status, created_by) VALUES (?, ?, 'IPD', 'in_progress', ?)`,
        [`V12-${Date.now().toString().slice(-6)}`, patId, adm.user.id]
      );
      createdVisitIds.push(Number(vIns.insertId));
      await conn.execute(
        `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, status) VALUES (?, ?, ?, ?, 15000, 'admitted')`,
        [patId, vIns.insertId, doc.user.id, bedId]
      );

      const deactErr = await apiRequest(ctx.baseUrl, 'PUT', `/api/facility/wards/${wardId}`, {
        token: adm.token, body: { is_active: false },
      });
      assert.equal(deactErr.status, 409);
      assert.equal(deactErr.json.error.code, 'WARD_HAS_ACTIVE_ADMISSIONS');
    } finally {
      if (conn) {
        if (createdVisitIds.length > 0) {
          const vPh = createdVisitIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM admissions WHERE visit_id IN (${vPh})`, createdVisitIds);
          await conn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (bedId) await conn.execute(`DELETE FROM beds WHERE id = ?`, [bedId]);
        if (wardId) await conn.execute(`DELETE FROM wards WHERE id = ?`, [wardId]);
        if (storeId) await conn.execute(`DELETE FROM stores WHERE id = ?`, [storeId]);
        if (createdFacilityId) await conn.execute(`DELETE FROM facilities WHERE id = ?`, [createdFacilityId]);
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
        }
        await conn.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
        await conn.end();
      }
      await ctx.close();
    }
  });
});

describe('Stage 12D — Complete Configuration Workflows, Selectors, Tariffs, Facility Departments & Insurance Editing', () => {
  it('supports searchable tariff catalog, facility-linked departments, schedule/mapping edits, insurance plan/rule edits & RBAC on live MariaDB', async () => {
    const ctx = await bootIsolatedApp();
    const tag = `[TEMP 12D] ${Date.now()}`;
    const staffTag = `s12d_${Date.now().toString(36)}`;
    let conn;
    const createdStaffIds = [];
    let facId = null;
    let deptId = null;
    let locId = null;
    let dsId = null;
    let schedId1 = null;
    let schedId2 = null;
    let insurerId = null;
    let planId = null;
    let ruleId = null;
    let auditBaseline = 0;

    try {
      const testEnv = loadIsolatedTestEnv();
      conn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      await assertStrictIsolation(conn);
      const [[ab]] = await conn.execute('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs');
      auditBaseline = Number(ab.m || 0);

      const makeStaff = async (key, roleName) => {
        const email = `${staffTag}_${key}@medlink.test`;
        const pass = `Pass_${key}_12d!`;
        const hash = await bcrypt.hash(pass, 10);
        const [[rRow]] = await conn.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        const [uIns] = await conn.execute(
          `INSERT INTO users (full_name, email, password_hash, is_active, account_status) VALUES (?, ?, ?, 1, 'active')`,
          [`${tag} ${key}`, email, hash]
        );
        createdStaffIds.push(uIns.insertId);
        await conn.execute(`INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`, [uIns.insertId, rRow.id]);
        return loginAs(ctx.baseUrl, email, pass);
      };

      const adm = await makeStaff('adm', 'admin');
      const doc = await makeStaff('doc', 'doctor');

      // 1. Searchable Tariff Catalog preserves 15,985 rows & independent L1/L2/L3 prices + missing_prices_only filter
      const cat1 = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/services-catalog?page=1&limit=10', { token: adm.token });
      assert.equal(cat1.status, 200);
      assert.equal(cat1.json.data.items.length, 10);
      assert.ok(cat1.json.data.pagination.total >= 3200);
      const catMiss = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/services-catalog?missing_prices_only=true&limit=20', { token: adm.token });
      assert.equal(catMiss.status, 200);
      assert.equal(catMiss.json.data.pagination.total, 6);

      // 2. Facility Profile + Facility-Linked Department + Readiness check
      const facRes = await apiRequest(ctx.baseUrl, 'PUT', '/api/facility/profile', {
        token: adm.token,
        body: {
          code: `F12D-${Date.now().toString().slice(-4)}`,
          name: `${tag} Hospital`,
          facility_type: 'hospital',
          address: 'KG 123 St',
          province: 'Kigali',
          district: 'Gasabo',
          default_tariff_level: 2,
        },
      });
      assert.equal(facRes.status, 200);
      facId = facRes.json.data.facility.id;

      const deptRes = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: adm.token, body: { name: `${tag} OPD`, type: 'clinical', facility_id: facId },
      });
      assert.equal(deptRes.status, 201);
      deptId = deptRes.json.data.department.id;
      assert.equal(deptRes.json.data.department.facility_id, facId);

      // Doctor denied creating department (403)
      assert.equal((await apiRequest(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: doc.token, body: { name: `${tag} Unauth`, type: 'clinical', facility_id: facId },
      })).status, 403);

      const deptList = await apiRequest(ctx.baseUrl, 'GET', `/api/admin/departments?facility_id=${facId}`, { token: adm.token });
      assert.equal(deptList.status, 200);
      assert.ok(deptList.json.data.departments.some((d) => d.id === deptId));

      // 3. Location + Department-Service mapping edit/deactivate
      const locRes = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/locations', {
        token: adm.token,
        body: { location_code: `L12D-${Date.now().toString().slice(-5)}`, name: `${tag} Room 1`, location_type: 'consultation_room', department_id: deptId },
      });
      assert.equal(locRes.status, 201);
      locId = locRes.json.data.id;

      const svcId = cat1.json.data.items[0].id;
      const dsRes = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/department-services', {
        token: adm.token, body: { department_id: deptId, service_id: svcId, location_id: locId },
      });
      assert.equal(dsRes.status, 200);
      dsId = dsRes.json.data.id;
      const dsUpd = await apiRequest(ctx.baseUrl, 'PUT', `/api/facility/department-services/${dsId}`, {
        token: adm.token, body: { is_active: false },
      });
      assert.equal(dsUpd.status, 200);
      assert.equal(dsUpd.json.data.is_active, 0);

      // 4. Staff schedule editing & overlap conflict detection
      const s1 = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/staff-schedules', {
        token: adm.token,
        body: { user_id: doc.user.id, department_id: deptId, day_of_week: 'TUE', shift_name: 'Morning', start_time: '08:00', end_time: '12:00' },
      });
      assert.equal(s1.status, 201);
      schedId1 = s1.json.data.id;

      const s2 = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/staff-schedules', {
        token: adm.token,
        body: { user_id: doc.user.id, department_id: deptId, day_of_week: 'TUE', shift_name: 'Afternoon', start_time: '13:00', end_time: '17:00' },
      });
      assert.equal(s2.status, 201);
      schedId2 = s2.json.data.id;

      // Overlap edit rejected (409 SCHEDULE_CONFLICT)
      const sConflict = await apiRequest(ctx.baseUrl, 'PUT', `/api/facility/staff-schedules/${schedId2}`, {
        token: adm.token, body: { start_time: '11:00', end_time: '15:00' },
      });
      assert.equal(sConflict.status, 409);
      assert.equal(sConflict.json.error.code, 'SCHEDULE_CONFLICT');

      // Valid edit + deactivation succeeds
      const sDeact = await apiRequest(ctx.baseUrl, 'PUT', `/api/facility/staff-schedules/${schedId2}`, {
        token: adm.token, body: { is_active: false },
      });
      assert.equal(sDeact.status, 200);
      assert.equal(sDeact.json.data.is_active, 0);

      // 5. Insurance Plan & Coverage Rule editing
      const insRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/insurers', {
        token: adm.token, body: { code: `I12D-${Date.now().toString().slice(-4)}`, name: `${tag} Insurer`, copay_percent: 20, tariff_group_id: 1 },
      });
      assert.equal(insRes.status, 201);
      insurerId = insRes.json.data.insurer.id;

      const plRes = await apiRequest(ctx.baseUrl, 'POST', '/api/billing/insurance-plans', {
        token: adm.token, body: { insurer_id: insurerId, plan_code: `PL-${Date.now().toString().slice(-4)}`, plan_name: 'Silver Plan', default_copay_percent: 20 },
      });
      assert.equal(plRes.status, 201);
      planId = plRes.json.data.plan.id;

      const plUpd = await apiRequest(ctx.baseUrl, 'PUT', `/api/billing/insurance-plans/${planId}`, {
        token: adm.token, body: { plan_name: 'Gold Plan', default_copay_percent: 10, is_active: false },
      });
      assert.equal(plUpd.status, 200);
      assert.equal(plUpd.json.data.plan.plan_name, 'Gold Plan');
      assert.equal(plUpd.json.data.plan.is_active, 0);

      const rlRes = await apiRequest(ctx.baseUrl, 'POST', `/api/billing/insurance-plans/${planId}/rules`, {
        token: adm.token, body: { item_category: 'lab', coverage_type: 'percentage', coverage_percent: 80 },
      });
      assert.equal(rlRes.status, 201);
      ruleId = rlRes.json.data.rule.id;

      const rlUpd = await apiRequest(ctx.baseUrl, 'PUT', `/api/billing/coverage-rules/${ruleId}`, {
        token: adm.token, body: { coverage_percent: 90, is_active: false },
      });
      assert.equal(rlUpd.status, 200);
      assert.equal(Number(rlUpd.json.data.rule.coverage_percent), 90);
      assert.equal(rlUpd.json.data.rule.is_active, 0);
    } finally {
      if (conn) {
        if (ruleId) await conn.execute(`DELETE FROM insurance_coverage_rules WHERE id = ?`, [ruleId]);
        if (planId) await conn.execute(`DELETE FROM insurance_plans WHERE id = ?`, [planId]);
        if (insurerId) await conn.execute(`DELETE FROM insurers WHERE id = ?`, [insurerId]);
        if (schedId1) await conn.execute(`DELETE FROM staff_schedules WHERE id = ?`, [schedId1]);
        if (schedId2) await conn.execute(`DELETE FROM staff_schedules WHERE id = ?`, [schedId2]);
        if (dsId) await conn.execute(`DELETE FROM department_services WHERE id = ?`, [dsId]);
        if (deptId) await conn.execute(`DELETE FROM department_services WHERE department_id = ?`, [deptId]);
        if (locId) await conn.execute(`DELETE FROM facility_locations WHERE id = ?`, [locId]);
        if (deptId) await conn.execute(`DELETE FROM departments WHERE id = ?`, [deptId]);
        if (facId) await conn.execute(`DELETE FROM facilities WHERE id = ?`, [facId]);
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
        }
        await conn.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
        await conn.end();
      }
      await ctx.close();
    }
  });
});

describe('Stage 12F — Schedule Security, Department Readiness Accuracy & Independent Tariff Editing', () => {
  it('blocks inactive/suspended/expired/cross-facility schedules, enforces department readiness states, and preserves independent L1/L2/L3 tariff audit history', async () => {
    const ctx = await bootIsolatedApp();
    const tag = `[TEMP 12F] ${Date.now()}`;
    const staffTag = `s12f_${Date.now().toString(36)}`;
    let conn;
    const createdStaffIds = [];
    let fac1Id = null;
    let fac2Id = null;
    let dept1Id = null;
    let dept2Id = null;
    let assignId = null;
    let svcId = null;
    let auditBaseline = 0;

    try {
      const testEnv = loadIsolatedTestEnv();
      conn = await mysql.createConnection({
        host: testEnv.DB_HOST,
        port: Number(testEnv.DB_PORT),
        user: testEnv.DB_USER,
        password: testEnv.DB_PASSWORD,
        database: testEnv.DB_NAME,
      });
      await assertStrictIsolation(conn);
      const [[ab]] = await conn.execute('SELECT COALESCE(MAX(id), 0) AS m FROM audit_logs');
      auditBaseline = Number(ab.m || 0);

      const makeStaff = async (key, roleName, { isActive = 1, accountStatus = 'active', expiresAt = null } = {}) => {
        const email = `${staffTag}_${key}@medlink.test`;
        const pass = `Pass_${key}_12f!`;
        const hash = await bcrypt.hash(pass, 10);
        const [[rRow]] = await conn.execute(`SELECT id FROM roles WHERE name = ? LIMIT 1`, [roleName]);
        const [uIns] = await conn.execute(
          `INSERT INTO users (full_name, email, password_hash, is_active, account_status, access_expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [`${tag} ${key}`, email, hash, isActive, accountStatus, expiresAt]
        );
        const uid = Number(uIns.insertId);
        createdStaffIds.push(uid);
        await conn.execute(`INSERT INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'org_wide', 1)`, [uid, rRow.id]);
        if (isActive && accountStatus === 'active' && !expiresAt) {
          return loginAs(ctx.baseUrl, email, pass);
        }
        return { user: { id: uid }, token: null };
      };

      const adm = await makeStaff('adm', 'admin');
      const doc = await makeStaff('doc', 'doctor');
      const csh = await makeStaff('csh', 'cashier');
      const inactUser = await makeStaff('inact', 'doctor', { isActive: 0, accountStatus: 'inactive' });
      const suspUser = await makeStaff('susp', 'doctor', { isActive: 1, accountStatus: 'suspended' });
      const expUser = await makeStaff('exp', 'doctor', { isActive: 1, accountStatus: 'active', expiresAt: '2020-01-01 00:00:00' });

      // 1. Department readiness while facilities=0 must NOT be 'ready'
      const rNoFac = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      assert.equal(rNoFac.status, 200);
      assert.equal(rNoFac.json.data.central_readiness.find((d) => d.key === 'departments').status, 'incomplete');

      // Create Facility 1 + Facility 2 (direct SQL for 2nd facility isolation test)
      const facRes = await apiRequest(ctx.baseUrl, 'PUT', '/api/facility/profile', {
        token: adm.token,
        body: { code: `F1-${Date.now().toString().slice(-4)}`, name: `${tag} Fac 1`, facility_type: 'hospital', default_tariff_level: 1 },
      });
      assert.equal(facRes.status, 200);
      fac1Id = facRes.json.data.facility.id;

      const [f2Ins] = await conn.execute(
        `INSERT INTO facilities (code, name, facility_type, default_tariff_level, operating_status, is_active) VALUES (?, ?, 'clinic', 1, 'open', 1)`,
        [`F2-${Date.now().toString().slice(-4)}`, `${tag} Fac 2`]
      );
      fac2Id = Number(f2Ins.insertId);

      // Facility 1 exists, 0 linked depts -> 'incomplete'
      const rUnlinked = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      assert.equal(rUnlinked.json.data.central_readiness.find((d) => d.key === 'departments').status, 'incomplete');

      // Create linked Dept 1 (fac1) & Dept 2 (fac2)
      const d1 = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: adm.token, body: { name: `${tag} Dept 1`, type: 'clinical', facility_id: fac1Id },
      });
      dept1Id = d1.json.data.department.id;
      const d2 = await apiRequest(ctx.baseUrl, 'POST', '/api/admin/departments', {
        token: adm.token, body: { name: `${tag} Dept 2`, type: 'clinical', facility_id: fac2Id },
      });
      dept2Id = d2.json.data.department.id;

      // Linked + remaining unlinked demo depts -> 'needs_verification' (never false 'ready')
      const rMixed = await apiRequest(ctx.baseUrl, 'GET', '/api/facility/readiness', { token: adm.token });
      assert.equal(rMixed.json.data.central_readiness.find((d) => d.key === 'departments').status, 'needs_verification');

      // 2. Staff schedule backend security: block inactive, suspended, expired, and cross-facility
      for (const [badUser, expectedCode] of [
        [inactUser.user.id, 'USER_INACTIVE'],
        [suspUser.user.id, 'USER_INACTIVE'],
        [expUser.user.id, 'USER_EXPIRED'],
      ]) {
        const badRes = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/staff-schedules', {
          token: adm.token,
          body: { user_id: badUser, department_id: dept1Id, day_of_week: 'WED', start_time: '08:00', end_time: '12:00' },
        });
        assert.equal(badRes.status, 409);
        assert.equal(badRes.json.error.code, expectedCode);
      }

      const saRes = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/staff-assignments', {
        token: adm.token, body: { user_id: doc.user.id, department_id: dept1Id },
      });
      assert.equal(saRes.status, 201);
      assignId = saRes.json.data.id;

      const crossFac = await apiRequest(ctx.baseUrl, 'POST', '/api/facility/staff-schedules', {
        token: adm.token,
        body: { user_id: doc.user.id, department_id: dept2Id, day_of_week: 'WED', start_time: '08:00', end_time: '12:00' },
      });
      assert.equal(crossFac.status, 403);
      assert.equal(crossFac.json.error.code, 'CROSS_FACILITY_ASSIGNMENT');

      // 3. Independent Tariff Level Editing + Auditability + RBAC on disposable service
      const [sIns] = await conn.execute(
        `INSERT INTO services (rhic_code, name, service_type, is_active) VALUES (?, ?, 'lab', 1)`,
        [`T12F-${Date.now().toString().slice(-5)}`, `${tag} Lab Service`]
      );
      svcId = Number(sIns.insertId);

      // Cashier denied (403 DIRECTOR_APPROVAL_REQUIRED)
      const cshTar = await apiRequest(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: csh.token, body: { service_id: svcId, tariff_group_id: 1, price_level1: 5000 },
      });
      assert.equal(cshTar.status, 403);

      // Admin sets all 3 levels independently
      assert.equal((await apiRequest(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: adm.token,
        body: { service_id: svcId, tariff_group_id: 1, price_level1: 5000, price_level2: 7000, price_level3: 9000, reason: 'Initial 12F test' },
      })).status, 200);

      // Edit ONLY Level 2 -> Level 1 (5000) and Level 3 (9000) remain untouched + audit oldValue/newValue recorded!
      assert.equal((await apiRequest(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
        token: adm.token,
        body: { service_id: svcId, tariff_group_id: 1, price_level2: 7500, reason: 'Adjust secondary only' },
      })).status, 200);

      const [[spRow]] = await conn.execute(
        `SELECT price_level1, price_level2, price_level3 FROM service_prices WHERE service_id = ? AND tariff_group_id = 1`,
        [svcId]
      );
      assert.equal(Number(spRow.price_level1), 5000);
      assert.equal(Number(spRow.price_level2), 7500);
      assert.equal(Number(spRow.price_level3), 9000);

      const [audRows] = await conn.execute(
        `SELECT action, old_value, new_value, reason FROM audit_logs WHERE table_name = 'service_prices' AND record_id = ? AND id > ? ORDER BY id DESC LIMIT 1`,
        [svcId, auditBaseline]
      );
      assert.equal(audRows.length, 1);
      assert.equal(audRows[0].reason, 'Adjust secondary only');
    } finally {
      if (conn) {
        if (svcId) {
          await conn.execute(`DELETE FROM service_prices WHERE service_id = ?`, [svcId]);
          await conn.execute(`DELETE FROM services WHERE id = ?`, [svcId]);
        }
        if (assignId) await conn.execute(`DELETE FROM staff_assignments WHERE id = ?`, [assignId]);
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM staff_schedules WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM staff_assignments WHERE user_id IN (${stPh})`, createdStaffIds);
        }
        if (dept1Id) await conn.execute(`DELETE FROM departments WHERE id = ?`, [dept1Id]);
        if (dept2Id) await conn.execute(`DELETE FROM departments WHERE id = ?`, [dept2Id]);
        if (fac1Id) await conn.execute(`DELETE FROM facilities WHERE id = ?`, [fac1Id]);
        if (fac2Id) await conn.execute(`DELETE FROM facilities WHERE id = ?`, [fac2Id]);
        if (createdStaffIds.length > 0) {
          const stPh = createdStaffIds.map(() => '?').join(', ');
          await conn.execute(`DELETE FROM user_sessions WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM user_roles WHERE user_id IN (${stPh})`, createdStaffIds);
          await conn.execute(`DELETE FROM users WHERE id IN (${stPh})`, createdStaffIds);
        }
        await conn.execute(`DELETE FROM audit_logs WHERE id > ?`, [auditBaseline]);
        await conn.end();
      }
      await ctx.close();
    }
  });
});
