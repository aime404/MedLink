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
    await assertStrictIsolation(adminConn);

    // Clean up ONLY test-created rows inside medlink_test (leave baseline medlink_test rows & DB intact)
    if (created.userIds.length > 0) {
      const uPlaceholders = created.userIds.map(() => '?').join(', ');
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

    await adminConn.end();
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
      const permUnderscore = await apiRequest(ctx.baseUrl, 'GET', '/api/admin/permissions?search=%5F', {
        token: admin1.token,
      });
      assert.equal(permUnderscore.status, 200);
      assert.equal(permUnderscore.json.data.permissions.length, 0);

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
  });
});
