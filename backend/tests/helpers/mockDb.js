const bcrypt = require('bcryptjs');

const CANONICAL_PERMISSIONS = [
  { id: 1, permission_code: 'users.view', permission_name: 'View Users', module_name: 'Administration' },
  { id: 2, permission_code: 'users.create', permission_name: 'Create Users', module_name: 'Administration' },
  { id: 3, permission_code: 'users.update', permission_name: 'Update Users', module_name: 'Administration' },
  { id: 4, permission_code: 'users.deactivate', permission_name: 'Deactivate Users', module_name: 'Administration' },
  { id: 5, permission_code: 'roles.manage', permission_name: 'Manage Roles', module_name: 'Administration' },
  { id: 6, permission_code: 'permissions.manage', permission_name: 'Manage Permissions', module_name: 'Administration' },
  { id: 7, permission_code: 'audit.view', permission_name: 'View Audit Logs', module_name: 'Administration' },
  { id: 8, permission_code: 'reports.view', permission_name: 'View Reports', module_name: 'Analytics' },
  { id: 9, permission_code: 'appointments.manage', permission_name: 'Manage Appointments', module_name: 'Appointments' },
  { id: 10, permission_code: 'billing.manage', permission_name: 'Manage Billing', module_name: 'Billing' },
  { id: 11, permission_code: 'admissions.manage', permission_name: 'Manage Admissions', module_name: 'Inpatient' },
];

const SYSTEM_ROLES = [
  { id: 1, name: 'admin' },
  { id: 2, name: 'receptionist' },
  { id: 3, name: 'nurse' },
  { id: 4, name: 'doctor' },
  { id: 5, name: 'lab' },
  { id: 6, name: 'imaging' },
  { id: 7, name: 'pharmacist' },
  { id: 8, name: 'cashier' },
];

function likeMatches(haystack, pattern) {
  if (haystack === null || haystack === undefined) return false;
  // Convert SQL LIKE pattern with ESCAPE '\' into RegExp
  let regexStr = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) {
      i += 1;
      regexStr += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (ch === '%') {
      regexStr += '.*';
    } else if (ch === '_') {
      regexStr += '.';
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, 'is').test(String(haystack));
}

function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

function createMockDatabase() {
  const adminHash = bcrypt.hashSync('AdminTest123', 4);
  const staffHash = bcrypt.hashSync('StaffTest123', 4);

  let state = {
    nextIds: { users: 10, roles: 9, departments: 3, audit_logs: 1 },
    users: [
      {
        id: 1,
        full_name: 'Primary Admin',
        email: 'admin@stmichel.rw',
        password_hash: adminHash,
        department_id: 1,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:00:00.000Z',
      },
      {
        id: 2,
        full_name: 'Secondary Admin',
        email: 'admin2@stmichel.rw',
        password_hash: adminHash,
        department_id: 1,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:05:00.000Z',
      },
      {
        id: 3,
        full_name: 'HR Clerk',
        email: 'hr@stmichel.rw',
        password_hash: staffHash,
        department_id: 1,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:10:00.000Z',
      },
      {
        id: 4,
        full_name: 'Doctor User',
        email: 'doctor@stmichel.rw',
        password_hash: staffHash,
        department_id: 2,
        license_no: 'RW-MD-001',
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: '2026-12-01T08:15:00.000Z',
      },
      {
        id: 5,
        full_name: 'Inactive User',
        email: 'inactive@stmichel.rw',
        password_hash: staffHash,
        department_id: 2,
        license_no: null,
        signature_image: null,
        stamp_image: null,
        is_active: 0,
        created_at: '2026-12-01T08:20:00.000Z',
      },
    ],
    roles: SYSTEM_ROLES.map((r) => ({ ...r })),
    user_roles: [
      { user_id: 1, role_id: 1 },
      { user_id: 2, role_id: 1 },
      { user_id: 3, role_id: 2 },
      { user_id: 4, role_id: 4 },
      { user_id: 5, role_id: 4 },
    ],
    permissions: CANONICAL_PERMISSIONS.map((p) => ({
      ...p,
      description: `${p.permission_name} description`,
      created_at: '2026-12-01T08:00:00.000Z',
    })),
    role_permissions: CANONICAL_PERMISSIONS.map((p) => ({ role_id: 1, permission_id: p.id })),
    departments: [
      { id: 1, name: 'Administration', type: 'admin', is_active: 1 },
      { id: 2, name: 'OPD_50%', type: 'clinical', is_active: 1 },
    ],
    audit_logs: [],
    appointments: [
      { id: 1, department_id: 2, doctor_id: 4, appointment_date: '2026-12-06', status: 'completed' },
      { id: 2, department_id: 2, doctor_id: 4, appointment_date: '2026-12-06', status: 'scheduled' },
    ],
    wards: [{ id: 1, ward_name: 'General Ward', ward_type: 'general', department_id: 2, is_active: 1 }],
    beds: [
      { id: 1, ward_id: 1, bed_number: 'B-01', status: 'occupied' },
      { id: 2, ward_id: 1, bed_number: 'B-02', status: 'available' },
    ],
    admissions: [{ id: 1, patient_id: 1, bed_id: 1, status: 'admitted' }],
    patients: [{ id: 1 }],
    visits: [{ id: 1, status: 'completed' }],
    invoices: [
      { id: 1, total_amount: 10000, patient_amount: 2000, insurance_amount: 8000, status: 'partial', created_at: '2026-12-06T10:00:00.000Z' },
    ],
    payments: [
      { id: 1, invoice_id: 1, amount: 2000, method: 'cash', paid_at: '2026-12-06T11:00:00.000Z' },
    ],
  };

  function runQuery(targetState, rawSql, params = []) {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    // 1. Auth / User lookup by email
    if (sql.includes('FROM users WHERE LOWER(email) = ?')) {
      const email = String(params[0]).toLowerCase();
      return [targetState.users.filter((u) => u.email.toLowerCase() === email).slice(0, 1)];
    }

    // 2. loadAuthenticatedUser user query
    if (sql.includes('FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?')) {
      const uid = Number(params[0]);
      const u = targetState.users.find((x) => x.id === uid);
      if (!u) return [[]];
      const dept = targetState.departments.find((d) => d.id === u.department_id);
      return [[{ ...u, department_name: dept ? dept.name : null }]];
    }

    // 3. getUserById query
    if (sql.includes('d.type AS department_type') && sql.includes('WHERE u.id = ?')) {
      const uid = Number(params[0]);
      const u = targetState.users.find((x) => x.id === uid);
      if (!u) return [[]];
      const dept = targetState.departments.find((d) => d.id === u.department_id);
      return [[{ ...u, department_name: dept ? dept.name : null, department_type: dept ? dept.type : null }]];
    }

    // 4. User roles / actor role names
    if (sql.includes('SELECT LOWER(r.name) AS role_name FROM user_roles ur')) {
      const uid = Number(params[0]);
      const rows = targetState.user_roles
        .filter((ur) => ur.user_id === uid)
        .map((ur) => targetState.roles.find((r) => r.id === ur.role_id))
        .filter(Boolean)
        .map((r) => ({ role_name: r.name.toLowerCase() }));
      return [rows];
    }

    if (sql.includes('SELECT r.id, r.name FROM user_roles ur INNER JOIN roles r')) {
      const uid = Number(params[0]);
      const rows = targetState.user_roles
        .filter((ur) => ur.user_id === uid)
        .map((ur) => targetState.roles.find((r) => r.id === ur.role_id))
        .filter(Boolean)
        .sort((a, b) => a.id - b.id);
      return [rows];
    }

    // 5. User permissions (auth / getUserById / role_permissions actor locks)
    if (sql.includes('SELECT DISTINCT p.permission_code FROM user_roles ur')) {
      const uid = Number(params[0]);
      const roleIds = new Set(targetState.user_roles.filter((ur) => ur.user_id === uid).map((ur) => ur.role_id));
      const permIds = new Set(targetState.role_permissions.filter((rp) => roleIds.has(rp.role_id)).map((rp) => rp.permission_id));
      const rows = targetState.permissions
        .filter((p) => permIds.has(p.id))
        .sort((a, b) => a.permission_code.localeCompare(b.permission_code))
        .map((p) => ({ permission_code: p.permission_code }));
      return [rows];
    }

    // 6. Stage 2B/2C Narrow Role, User, UserRole, and RolePermission locking queries
    if (sql.includes("SELECT id, name FROM roles WHERE name = 'admin' FOR UPDATE")) {
      return [targetState.roles.filter((r) => r.name.toLowerCase() === 'admin').map((r) => ({ id: r.id, name: r.name }))];
    }
    if (sql.includes('SELECT user_id FROM user_roles WHERE role_id = ? ORDER BY user_id ASC')) {
      const rid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.role_id === rid)
          .slice()
          .sort((a, b) => a.user_id - b.user_id)
          .map((ur) => ({ user_id: ur.user_id })),
      ];
    }
    if (sql.includes('SELECT id, name FROM roles ORDER BY id ASC FOR UPDATE')) {
      return [targetState.roles.slice().sort((a, b) => a.id - b.id).map((r) => ({ id: r.id, name: r.name }))];
    }
    if (sql.includes('SELECT id, is_active FROM users WHERE id = ? FOR UPDATE')) {
      const uid = Number(params[0]);
      return [targetState.users.filter((u) => u.id === uid).map((u) => ({ id: u.id, is_active: u.is_active }))];
    }
    if (sql.includes('FROM users WHERE id IN (')) {
      const hasAdminSub = sql.includes('OR id IN (SELECT ur.user_id FROM user_roles ur WHERE ur.role_id = ?)');
      const idParams = hasAdminSub ? params.slice(0, -1).map(Number) : params.map(Number);
      const explicitSet = new Set(idParams);
      const adminUserIds = hasAdminSub
        ? new Set(
            targetState.user_roles
              .filter((ur) => ur.role_id === Number(params[params.length - 1]))
              .map((ur) => ur.user_id)
          )
        : new Set();
      return [
        targetState.users
          .filter((u) => explicitSet.has(u.id) || adminUserIds.has(u.id))
          .sort((a, b) => a.id - b.id),
      ];
    }
    if (sql.includes('SELECT ur.user_id, ur.role_id FROM user_roles ur WHERE ur.user_id IN (')) {
      const uidSet = new Set(params.map(Number));
      return [
        targetState.user_roles
          .filter((ur) => uidSet.has(ur.user_id))
          .slice()
          .sort((a, b) => a.user_id - b.user_id || a.role_id - b.role_id)
          .map((ur) => ({ user_id: ur.user_id, role_id: ur.role_id })),
      ];
    }
    if (sql.includes('SELECT ur.role_id FROM user_roles ur WHERE ur.user_id = ?')) {
      const uid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.user_id === uid)
          .slice()
          .sort((a, b) => a.role_id - b.role_id)
          .map((ur) => ({ role_id: ur.role_id })),
      ];
    }
    if (sql.includes('SELECT id, LOWER(name) AS role_name FROM roles WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [
        targetState.roles
          .filter((r) => ids.has(r.id))
          .map((r) => ({ id: r.id, role_name: r.name.toLowerCase() })),
      ];
    }
    if (sql.includes('SELECT rp.role_id, rp.permission_id FROM role_permissions rp WHERE rp.role_id IN (')) {
      const ridSet = new Set(params.map(Number));
      return [
        targetState.role_permissions
          .filter((rp) => ridSet.has(rp.role_id))
          .slice()
          .sort((a, b) => a.role_id - b.role_id || a.permission_id - b.permission_id)
          .map((rp) => ({ role_id: rp.role_id, permission_id: rp.permission_id })),
      ];
    }
    if (sql.includes('SELECT rp.permission_id FROM role_permissions rp WHERE rp.role_id = ?')) {
      const rid = Number(params[0]);
      return [
        targetState.role_permissions
          .filter((rp) => rp.role_id === rid)
          .slice()
          .sort((a, b) => a.permission_id - b.permission_id)
          .map((rp) => ({ permission_id: rp.permission_id })),
      ];
    }
    if (sql.includes('SELECT id, permission_code FROM permissions WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [
        targetState.permissions
          .filter((p) => ids.has(p.id))
          .map((p) => ({ id: p.id, permission_code: p.permission_code })),
      ];
    }
    if (sql.includes('SELECT ur.user_id, ur.role_id, r.name AS role_name FROM user_roles ur')) {
      const hasAdminOr = sql.includes('OR ur.role_id = ?');
      const uidParams = hasAdminOr ? params.slice(0, -1).map(Number) : params.map(Number);
      const uidSet = new Set(uidParams);
      const adminRid = hasAdminOr ? Number(params[params.length - 1]) : null;
      return [
        targetState.user_roles
          .filter((ur) => uidSet.has(ur.user_id) || (adminRid !== null && ur.role_id === adminRid))
          .slice()
          .sort((a, b) => a.user_id - b.user_id || a.role_id - b.role_id)
          .map((ur) => {
            const r = targetState.roles.find((x) => x.id === ur.role_id);
            return { user_id: ur.user_id, role_id: ur.role_id, role_name: r ? r.name : '' };
          }),
      ];
    }
    if (sql.includes('SELECT ur.role_id, LOWER(r.name) AS role_name FROM user_roles ur')) {
      const uid = Number(params[0]);
      return [
        targetState.user_roles
          .filter((ur) => ur.user_id === uid)
          .slice()
          .sort((a, b) => a.role_id - b.role_id)
          .map((ur) => {
            const r = targetState.roles.find((x) => x.id === ur.role_id);
            return { role_id: ur.role_id, role_name: r ? r.name.toLowerCase() : '' };
          }),
      ];
    }
    if (sql.includes('SELECT rp.role_id, rp.permission_id, p.permission_code FROM role_permissions rp')) {
      const ridSet = new Set(params.map(Number));
      return [
        targetState.role_permissions
          .filter((rp) => ridSet.has(rp.role_id))
          .slice()
          .sort((a, b) => a.role_id - b.role_id || a.permission_id - b.permission_id)
          .map((rp) => {
            const p = targetState.permissions.find((x) => x.id === rp.permission_id);
            return {
              role_id: rp.role_id,
              permission_id: rp.permission_id,
              permission_code: p ? p.permission_code : '',
            };
          }),
      ];
    }
    if (sql.includes("SELECT id FROM roles WHERE LOWER(name) = 'admin' FOR UPDATE")) {
      return [targetState.roles.filter((r) => r.name.toLowerCase() === 'admin').map((r) => ({ id: r.id }))];
    }
    if (sql.includes('SELECT u.id FROM users u INNER JOIN user_roles ur ON ur.user_id = u.id WHERE ur.role_id = ? AND u.is_active = 1')) {
      const adminRoleId = Number(params[0]);
      const adminUserIds = new Set(targetState.user_roles.filter((ur) => ur.role_id === adminRoleId).map((ur) => ur.user_id));
      const rows = targetState.users
        .filter((u) => adminUserIds.has(u.id) && Number(u.is_active) === 1)
        .sort((a, b) => a.id - b.id)
        .map((u) => ({ id: u.id }));
      return [rows];
    }
    if (sql.includes('FROM users WHERE id = ? FOR UPDATE') || sql.includes('SELECT id, email FROM users WHERE id = ? FOR UPDATE')) {
      const uid = Number(params[0]);
      return [targetState.users.filter((u) => u.id === uid)];
    }

    // 7. Users list & count
    if (sql.startsWith('SELECT COUNT(*) AS total FROM users u')) {
      let list = [...targetState.users];
      let idx = 0;
      if (sql.includes('u.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 3;
        list = list.filter((u) => likeMatches(u.full_name, pat) || likeMatches(u.email, pat) || likeMatches(u.license_no, pat));
      }
      if (sql.includes('urf.role_id = ?')) {
        const rid = Number(params[idx++]);
        const uids = new Set(targetState.user_roles.filter((ur) => ur.role_id === rid).map((ur) => ur.user_id));
        list = list.filter((u) => uids.has(u.id));
      }
      if (sql.includes('u.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((u) => u.department_id === did);
      }
      if (sql.includes('u.is_active = ?')) {
        const act = Number(params[idx++]);
        list = list.filter((u) => Number(u.is_active) === act);
      }
      return [[{ total: list.length }]];
    }

    if (sql.includes('GROUP_CONCAT(DISTINCT CONCAT(r.id') && sql.includes('FROM users u')) {
      let list = [...targetState.users];
      let idx = 0;
      if (sql.includes('u.full_name LIKE ?')) {
        const pat = params[idx];
        idx += 3;
        list = list.filter((u) => likeMatches(u.full_name, pat) || likeMatches(u.email, pat) || likeMatches(u.license_no, pat));
      }
      if (sql.includes('urf.role_id = ?')) {
        const rid = Number(params[idx++]);
        const uids = new Set(targetState.user_roles.filter((ur) => ur.role_id === rid).map((ur) => ur.user_id));
        list = list.filter((u) => uids.has(u.id));
      }
      if (sql.includes('u.department_id = ?')) {
        const did = Number(params[idx++]);
        list = list.filter((u) => u.department_id === did);
      }
      if (sql.includes('u.is_active = ?')) {
        const act = Number(params[idx++]);
        list = list.filter((u) => Number(u.is_active) === act);
      }
      const rows = list.map((u) => {
        const dept = targetState.departments.find((d) => d.id === u.department_id);
        const rPairs = targetState.user_roles
          .filter((ur) => ur.user_id === u.id)
          .map((ur) => targetState.roles.find((r) => r.id === ur.role_id))
          .filter(Boolean)
          .sort((a, b) => a.id - b.id)
          .map((r) => `${r.id}:${r.name}`)
          .join('|');
        return { ...u, department_name: dept ? dept.name : null, role_pairs: rPairs || null };
      });
      return [rows];
    }

    // 8. User mutations
    if (sql.startsWith('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ?')) {
      const email = String(params[0]).toLowerCase();
      const uid = Number(params[1]);
      return [targetState.users.filter((u) => u.email.toLowerCase() === email && u.id !== uid)];
    }
    if (sql.startsWith('SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1')) {
      const email = String(params[0]).toLowerCase();
      return [targetState.users.filter((u) => u.email.toLowerCase() === email).slice(0, 1)];
    }
    if (sql.startsWith('INSERT INTO users (')) {
      const id = targetState.nextIds.users++;
      targetState.users.push({
        id,
        full_name: params[0],
        email: params[1],
        password_hash: params[2],
        department_id: params[3],
        license_no: params[4],
        signature_image: null,
        stamp_image: null,
        is_active: 1,
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE users SET full_name = ?, email = ?, department_id = ?, license_no = ? WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[4]));
      if (u) {
        u.full_name = params[0];
        u.email = params[1];
        u.department_id = params[2];
        u.license_no = params[3];
      }
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE users SET is_active = ? WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[1]));
      if (u) u.is_active = Number(params[0]);
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE users SET password_hash = ? WHERE id = ?')) {
      const u = targetState.users.find((x) => x.id === Number(params[1]));
      if (u) u.password_hash = params[0];
      return [{ affectedRows: u ? 1 : 0 }];
    }
    if (sql.startsWith('DELETE FROM user_roles WHERE user_id = ? AND role_id = ?')) {
      targetState.user_roles = targetState.user_roles.filter(
        (ur) => !(ur.user_id === Number(params[0]) && ur.role_id === Number(params[1]))
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM user_roles WHERE user_id = ?')) {
      targetState.user_roles = targetState.user_roles.filter((ur) => ur.user_id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('INSERT INTO user_roles (user_id, role_id)')) {
      targetState.user_roles.push({ user_id: Number(params[0]), role_id: Number(params[1]) });
      return [{ affectedRows: 1 }];
    }

    // 9. Roles & Role Permissions
    if (sql.includes('FROM roles WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [targetState.roles.filter((r) => ids.has(r.id)).sort((a, b) => a.id - b.id)];
    }
    if (sql.includes('FROM roles WHERE id = ?')) {
      const rid = Number(params[0]);
      return [targetState.roles.filter((r) => r.id === rid)];
    }
    if (sql.startsWith('SELECT id FROM roles WHERE LOWER(name) = ? AND id <> ?')) {
      const name = String(params[0]).toLowerCase();
      const rid = Number(params[1]);
      return [targetState.roles.filter((r) => r.name.toLowerCase() === name && r.id !== rid)];
    }
    if (sql.startsWith('SELECT id FROM roles WHERE LOWER(name) = ?')) {
      const name = String(params[0]).toLowerCase();
      return [targetState.roles.filter((r) => r.name.toLowerCase() === name)];
    }
    if (sql.startsWith('INSERT INTO roles (name)')) {
      const id = targetState.nextIds.roles++;
      targetState.roles.push({ id, name: params[0] });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE roles SET name = ? WHERE id = ?')) {
      const r = targetState.roles.find((x) => x.id === Number(params[1]));
      if (r) r.name = params[0];
      return [{ affectedRows: r ? 1 : 0 }];
    }
    if (sql.startsWith('SELECT user_id FROM user_roles WHERE role_id = ? FOR UPDATE')) {
      return [targetState.user_roles.filter((ur) => ur.role_id === Number(params[0]))];
    }
    if (sql.startsWith('SELECT COUNT(*) AS user_count FROM user_roles WHERE role_id = ?')) {
      return [[{ user_count: targetState.user_roles.filter((ur) => ur.role_id === Number(params[0])).length }]];
    }
    if (sql.startsWith('DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN')) {
      const rid = Number(params[0]);
      const rmIds = new Set(params.slice(1).map(Number));
      targetState.role_permissions = targetState.role_permissions.filter(
        (rp) => !(rp.role_id === rid && rmIds.has(rp.permission_id))
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?')) {
      targetState.role_permissions = targetState.role_permissions.filter(
        (rp) => !(rp.role_id === Number(params[0]) && rp.permission_id === Number(params[1]))
      );
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM role_permissions WHERE role_id = ?')) {
      targetState.role_permissions = targetState.role_permissions.filter((rp) => rp.role_id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.startsWith('DELETE FROM roles WHERE id = ?')) {
      targetState.roles = targetState.roles.filter((r) => r.id !== Number(params[0]));
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM roles r LEFT JOIN')) {
      return [
        targetState.roles.map((r) => ({
          id: r.id,
          name: r.name,
          user_count: targetState.user_roles.filter((ur) => ur.role_id === r.id).length,
          permission_count: targetState.role_permissions.filter((rp) => rp.role_id === r.id).length,
        })),
      ];
    }
    if (sql.includes('FROM user_roles ur INNER JOIN users u ON u.id = ur.user_id WHERE ur.role_id = ?')) {
      const rid = Number(params[0]);
      const uids = new Set(targetState.user_roles.filter((ur) => ur.role_id === rid).map((ur) => ur.user_id));
      return [
        targetState.users
          .filter((u) => uids.has(u.id))
          .map((u) => {
            const dept = targetState.departments.find((d) => d.id === u.department_id);
            return { ...u, department_name: dept ? dept.name : null };
          }),
      ];
    }
    if (sql.includes('FROM role_permissions rp INNER JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?')) {
      const rid = Number(params[0]);
      const pids = new Set(targetState.role_permissions.filter((rp) => rp.role_id === rid).map((rp) => rp.permission_id));
      return [targetState.permissions.filter((p) => pids.has(p.id))];
    }
    if (sql.includes('FROM role_permissions rp INNER JOIN roles r ON r.id = rp.role_id')) {
      return [
        targetState.role_permissions.map((rp) => {
          const r = targetState.roles.find((x) => x.id === rp.role_id);
          return { permission_id: rp.permission_id, role_id: rp.role_id, role_name: r ? r.name : '' };
        }),
      ];
    }
    if (sql.startsWith('SELECT role_id, permission_id FROM role_permissions WHERE role_id = ? AND permission_id = ?')) {
      return [
        targetState.role_permissions.filter(
          (rp) => rp.role_id === Number(params[0]) && rp.permission_id === Number(params[1])
        ),
      ];
    }
    if (sql.startsWith('INSERT INTO role_permissions (role_id, permission_id)')) {
      targetState.role_permissions.push({ role_id: Number(params[0]), permission_id: Number(params[1]) });
      return [{ affectedRows: 1 }];
    }

    // 10. Permissions queries
    if (sql.includes('FROM permissions WHERE id IN (')) {
      const ids = new Set(params.map(Number));
      return [targetState.permissions.filter((p) => ids.has(p.id))];
    }
    if (sql.includes('FROM permissions WHERE id = ?')) {
      return [targetState.permissions.filter((p) => p.id === Number(params[0]))];
    }
    if (sql.includes('FROM permissions p')) {
      let list = [...targetState.permissions];
      let idx = 0;
      if (sql.includes('LOWER(p.module_name) = LOWER(?)')) {
        const mod = String(params[idx++]).toLowerCase();
        list = list.filter((p) => p.module_name.toLowerCase() === mod);
      }
      if (sql.includes('p.permission_code LIKE ?')) {
        const pat = params[idx];
        list = list.filter(
          (p) => likeMatches(p.permission_code, pat) || likeMatches(p.permission_name, pat) || likeMatches(p.module_name, pat)
        );
      }
      return [list];
    }

    // 11. Departments queries
    if (sql.includes('SELECT id, name, is_active FROM departments WHERE id = ?')) {
      return [targetState.departments.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.includes('SELECT d.id, d.name, d.type, d.is_active') && !sql.includes('staff_count')) {
      let list = [...targetState.departments];
      let idx = 0;
      if (sql.includes('WHERE d.id = ?')) {
        list = list.filter((d) => d.id === Number(params[0]));
      } else {
        if (sql.includes('d.name LIKE ?')) {
          const pat = params[idx++];
          list = list.filter((d) => likeMatches(d.name, pat));
        }
        if (sql.includes('d.type = ?')) {
          const tp = params[idx++];
          list = list.filter((d) => d.type === tp);
        }
        if (sql.includes('d.is_active = ?')) {
          const act = Number(params[idx++]);
          list = list.filter((d) => Number(d.is_active) === act);
        }
      }
      return [list];
    }
    if (sql.includes('FROM departments d LEFT JOIN')) {
      let list = [...targetState.departments];
      if (sql.includes('d.name LIKE ?')) {
        list = list.filter((d) => likeMatches(d.name, params[0]));
      }
      return [
        list.map((d) => ({
          ...d,
          staff_count: targetState.users.filter((u) => u.department_id === d.id).length,
          active_staff_count: targetState.users.filter((u) => u.department_id === d.id && u.is_active === 1).length,
          ward_count: targetState.wards.filter((w) => w.department_id === d.id && w.is_active === 1).length,
          appointment_count: targetState.appointments.filter((a) => a.department_id === d.id).length,
        })),
      ];
    }
    if (sql.includes('FROM users u LEFT JOIN user_roles') && sql.includes('WHERE u.department_id = ?')) {
      const did = Number(params[0]);
      return [
        targetState.users
          .filter((u) => u.department_id === did)
          .map((u) => ({
            ...u,
            role_names: targetState.user_roles
              .filter((ur) => ur.user_id === u.id)
              .map((ur) => targetState.roles.find((r) => r.id === ur.role_id)?.name)
              .filter(Boolean)
              .join(','),
          })),
      ];
    }
    if (sql.includes('SELECT COUNT(*) AS ward_count FROM wards')) {
      return [[{ ward_count: targetState.wards.filter((w) => w.department_id === Number(params[0]) && w.is_active === 1).length }]];
    }
    if (sql.includes('SELECT COUNT(*) AS appointment_count FROM appointments')) {
      return [[{ appointment_count: targetState.appointments.filter((a) => a.department_id === Number(params[0])).length }]];
    }
    if (sql.startsWith('SELECT id FROM departments WHERE LOWER(name) = LOWER(?) AND id <> ?')) {
      return [
        targetState.departments.filter(
          (d) => d.name.toLowerCase() === String(params[0]).toLowerCase() && d.id !== Number(params[1])
        ),
      ];
    }
    if (sql.startsWith('SELECT id FROM departments WHERE LOWER(name) = LOWER(?) LIMIT 1')) {
      return [targetState.departments.filter((d) => d.name.toLowerCase() === String(params[0]).toLowerCase())];
    }
    if (sql.startsWith('SELECT id, name, type, is_active FROM departments WHERE id = ? FOR UPDATE')) {
      return [targetState.departments.filter((d) => d.id === Number(params[0]))];
    }
    if (sql.startsWith('INSERT INTO departments')) {
      const id = targetState.nextIds.departments++;
      targetState.departments.push({ id, name: params[0], type: params[1], is_active: 1 });
      return [{ insertId: id }];
    }
    if (sql.startsWith('UPDATE departments SET name = ?, type = ? WHERE id = ?')) {
      const d = targetState.departments.find((x) => x.id === Number(params[2]));
      if (d) {
        d.name = params[0];
        d.type = params[1];
      }
      return [{ affectedRows: d ? 1 : 0 }];
    }
    if (sql.startsWith('UPDATE departments SET is_active = ? WHERE id = ?')) {
      const d = targetState.departments.find((x) => x.id === Number(params[1]));
      if (d) d.is_active = Number(params[0]);
      return [{ affectedRows: d ? 1 : 0 }];
    }

    // 12. Audit logs
    if (sql.startsWith('INSERT INTO audit_logs')) {
      const id = targetState.nextIds.audit_logs++;
      targetState.audit_logs.push({
        id,
        user_id: params[0],
        action: params[1],
        table_name: params[2],
        record_id: params[3],
        old_value: params[4],
        new_value: params[5],
        reason: params[6],
        created_at: new Date().toISOString(),
      });
      return [{ insertId: id }];
    }
    if (sql.startsWith('SELECT COUNT(*) AS audit_count FROM audit_logs WHERE user_id = ?')) {
      return [[{ audit_count: targetState.audit_logs.filter((a) => a.user_id === Number(params[0])).length }]];
    }
    if (sql.startsWith('SELECT COUNT(*) AS total FROM audit_logs a')) {
      let list = [...targetState.audit_logs];
      let idx = 0;
      if (sql.includes('a.user_id = ?')) {
        const uid = Number(params[idx++]);
        list = list.filter((a) => a.user_id === uid);
      }
      if (sql.includes('a.action = ?')) {
        const act = params[idx++];
        list = list.filter((a) => a.action === act);
      }
      if (sql.includes('a.table_name = ?')) {
        const tbl = params[idx++];
        list = list.filter((a) => a.table_name === tbl);
      }
      if (sql.includes('a.record_id = ?')) {
        const rid = Number(params[idx++]);
        list = list.filter((a) => a.record_id === rid);
      }
      if (sql.includes('a.reason LIKE ?')) {
        const pat = params[idx];
        list = list.filter((a) => {
          const u = targetState.users.find((x) => x.id === a.user_id);
          return (
            likeMatches(a.reason, pat) ||
            likeMatches(a.table_name, pat) ||
            likeMatches(u ? u.full_name : null, pat) ||
            likeMatches(u ? u.email : null, pat)
          );
        });
      }
      return [[{ total: list.length }]];
    }
    if (sql.includes('FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id') && sql.includes('WHERE a.id = ?')) {
      const row = targetState.audit_logs.find((a) => a.id === Number(params[0]));
      if (!row) return [[]];
      const u = targetState.users.find((x) => x.id === row.user_id);
      return [[{ ...row, actor_full_name: u ? u.full_name : null, actor_email: u ? u.email : null }]];
    }
    if (sql.includes('FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id')) {
      let list = [...targetState.audit_logs];
      let idx = 0;
      if (sql.includes('a.user_id = ?')) {
        const uid = Number(params[idx++]);
        list = list.filter((a) => a.user_id === uid);
      }
      if (sql.includes('a.action = ?')) {
        const act = params[idx++];
        list = list.filter((a) => a.action === act);
      }
      if (sql.includes('a.table_name = ?')) {
        const tbl = params[idx++];
        list = list.filter((a) => a.table_name === tbl);
      }
      if (sql.includes('a.record_id = ?')) {
        const rid = Number(params[idx++]);
        list = list.filter((a) => a.record_id === rid);
      }
      if (sql.includes('a.reason LIKE ?')) {
        const pat = params[idx];
        list = list.filter((a) => {
          const u = targetState.users.find((x) => x.id === a.user_id);
          return (
            likeMatches(a.reason, pat) ||
            likeMatches(a.table_name, pat) ||
            likeMatches(u ? u.full_name : null, pat) ||
            likeMatches(u ? u.email : null, pat)
          );
        });
      }
      const rows = list
        .slice()
        .reverse()
        .map((a) => {
          const u = targetState.users.find((x) => x.id === a.user_id);
          return { ...a, actor_full_name: u ? u.full_name : null, actor_email: u ? u.email : null };
        });
      return [rows];
    }

    // 13. Dashboard analytics queries
    if (sql.includes('SELECT COUNT(*) AS total_patients FROM patients')) {
      return [[{ total_patients: targetState.patients.length }]];
    }
    if (sql.includes('AS total_staff') && sql.includes('FROM users')) {
      return [[{ total_staff: targetState.users.length, active_staff: targetState.users.filter((u) => u.is_active === 1).length }]];
    }
    if (sql.includes('AS total_departments') && sql.includes('FROM departments')) {
      return [[{ total_departments: targetState.departments.length, active_departments: targetState.departments.filter((d) => d.is_active === 1).length }]];
    }
    if (sql.includes('AS total_visits') && sql.includes('FROM visits')) {
      return [[{ total_visits: targetState.visits.length, pending_visits: 0, in_progress_visits: 0, completed_visits: targetState.visits.length }]];
    }
    if (sql.includes('AS total_admissions') && sql.includes('FROM admissions')) {
      return [[{ total_admissions: targetState.admissions.length, active_admissions: targetState.admissions.filter((a) => a.status === 'admitted').length }]];
    }
    if (sql.includes('AS invoice_count') && sql.includes('FROM invoices i')) {
      const total = targetState.invoices.reduce((s, i) => s + i.total_amount, 0);
      const pat = targetState.invoices.reduce((s, i) => s + i.patient_amount, 0);
      const ins = targetState.invoices.reduce((s, i) => s + i.insurance_amount, 0);
      return [[{ invoice_count: targetState.invoices.length, total_invoiced: total, patient_billed: pat, insurance_billed: ins }]];
    }
    if (sql.includes('GROUP BY i.status')) {
      return [[{ status: 'partial', count: targetState.invoices.length, total_amount: 10000 }]];
    }
    if (sql.includes('AS payment_count') && sql.includes('FROM payments p')) {
      const tot = targetState.payments.reduce((s, p) => s + p.amount, 0);
      const pat = targetState.payments.filter((p) => p.method !== 'insurance').reduce((s, p) => s + p.amount, 0);
      const ins = targetState.payments.filter((p) => p.method === 'insurance').reduce((s, p) => s + p.amount, 0);
      return [[{ payment_count: targetState.payments.length, total_collected: tot, patient_collected: pat, insurance_collected: ins }]];
    }
    if (sql.includes('GROUP BY p.method')) {
      return [[{ method: 'cash', count: 1, total_amount: 2000 }]];
    }
    if (sql.includes('AS patient_outstanding') && sql.includes('FROM invoices i')) {
      return [[{ unpaid_invoice_count: 1, patient_outstanding: 0, insurance_outstanding: 8000, total_outstanding: 8000 }]];
    }
    if (sql.includes('GROUP BY DATE(i.created_at)')) {
      return [[{ date: '2026-12-06', invoice_count: 1, total_invoiced: 10000 }]];
    }
    if (sql.includes('GROUP BY DATE(p.paid_at)')) {
      return [[{ date: '2026-12-06', payment_count: 1, total_collected: 2000, patient_collected: 2000, insurance_collected: 0 }]];
    }
    if (sql.includes('AS today_count') && sql.includes('FROM appointments a')) {
      return [[{ total: 2, today_count: 2, scheduled: 1, confirmed: 0, checked_in: 0, completed: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('GROUP BY a.department_id')) {
      return [[{ department_id: 2, department_name: 'OPD_50%', total: 2, pending: 1, completed: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('GROUP BY a.doctor_id')) {
      return [[{ doctor_id: 4, doctor_name: 'Doctor User', total: 2, completed: 1, pending: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('GROUP BY a.appointment_date')) {
      return [[{ date: '2026-12-06', total: 2, completed: 1, pending: 1, cancelled: 0, no_show: 0 }]];
    }
    if (sql.includes('FROM wards w')) {
      return [[{
        ward_id: 1,
        ward_name: 'General Ward',
        ward_type: 'general',
        department_id: 2,
        department_name: 'OPD_50%',
        total_beds: 2,
        available_beds: 1,
        occupied_beds: 1,
        reserved_beds: 0,
        maintenance_beds: 0,
        active_admissions: 1,
      }]];
    }

    throw new Error(`Unmocked SQL query in test harness: ${sql}`);
  }

  const pool = {
    async execute(sql, params) {
      return runQuery(state, sql, params);
    },
    async getConnection() {
      return {
        async ping() {},
        release() {},
      };
    },
    async end() {},
  };

  async function verifyConnection() {}

  let nextTxHook = null;

  async function withTransaction(callback) {
    if (typeof nextTxHook === 'function') {
      const hook = nextTxHook;
      nextTxHook = null;
      await hook(state);
    }
    const snapshot = cloneState(state);
    const conn = {
      async execute(sql, params) {
        return runQuery(state, sql, params);
      },
    };
    try {
      return await callback(conn);
    } catch (err) {
      // Simulate InnoDB ROLLBACK
      state = snapshot;
      throw err;
    }
  }

  return {
    pool,
    verifyConnection,
    withTransaction,
    getState: () => state,
    setNextTransactionHook: (fn) => {
      nextTxHook = fn;
    },
  };
}

module.exports = {
  createMockDatabase,
  CANONICAL_PERMISSIONS,
};
