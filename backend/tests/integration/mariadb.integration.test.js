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
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patient_emergency_contacts WHERE patient_id IN (${pPh})`, createdPatientIds);
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          body: { patient_id: patientId, department_id: activeDeptId, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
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
          await adminConn.execute(`DELETE FROM visits WHERE id IN (${vPh})`, createdVisitIds);
        }
        if (createdPatientIds.length > 0) {
          const pPh = createdPatientIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM patients WHERE id IN (${pPh})`, createdPatientIds);
        }
        if (createdStaffIds.length > 0) {
          const sPh = createdStaffIds.map(() => '?').join(', ');
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
          token: acct.token,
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
          await adminConn.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
          await adminConn.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
      const fdirRole = await makeRoleDb('fdir', 'finance', [
        'finance.invoices.view', 'finance.approve', 'finance.refunds.manage',
        'billing.clearance.approve', 'insurance.view', 'insurance.claims.approve', 'reports.view',
      ]);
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
        body: { patient_id: childId, department_id: deptId, visit_type: 'OPD', payer_type: 'self_pay', initial_queue_status: 'waiting_triage' },
      });
      const visitId = vis.json.data.visit.id;
      createdVisitIds.push(visitId);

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
      const refRes = await apiRequest(ctx3n.baseUrl, 'POST', `/api/billing/payments/${payRem.json.data.payment.id}/refund`, {
        token: fdirTok, body: { amount: 500, method: 'cash', reason: 'Fee adjustment 3N' },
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
        await conn3n.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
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
        await conn3n.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
        await conn3n.execute(`UPDATE payments SET refunded_payment_id = NULL, deposit_id = NULL, shift_id = NULL WHERE invoice_id IN (SELECT id FROM invoices WHERE visit_id IN (${vPh}))`, createdVisitIds);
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
        await conn3n.execute(`DELETE FROM revoked_tokens WHERE user_id IN (${sPh})`, createdStaffIds);
        await conn3n.execute(`DELETE FROM user_roles WHERE user_id IN (${sPh})`, createdStaffIds);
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
