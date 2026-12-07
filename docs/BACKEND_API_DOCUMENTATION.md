# MEDLINK — Backend API Documentation (Milestones 2 & 3)

**Master Functional Specification:** `MEDLINK GUIDEBOOK-1.pdf` (DIRECA Company Ltd)  
**Backend Stack:** Node.js + Express.js + `mysql2/promise` (`medlink` MariaDB/MySQL database — currently verified canonical baseline: **32 tables** and **11 permissions**; see [CANONICAL_DATABASE_BASELINE.md](./CANONICAL_DATABASE_BASELINE.md). *Historical note: earlier drafts referenced 41 tables and 21 permissions from an unrecovered Windows host dump.*)
**Scope:** Milestone 2 (Authentication, JWT & Live DB RBAC) and Milestone 3 (Administrator APIs: Departments, Audit Logs, Roles, Permissions, User Management, Dashboard Analytics).

---

## 1. Architecture & Folder Structure

The backend follows a layered architecture:
`Express App (helmet, cors, rate-limit)` → `Routes` → `Auth & RBAC Middleware` → `Controllers (input validation)` → `Services (parameterized SQL, InnoDB transactions, atomic audit logging)` → `Centralized Error Handler`.

```text
C:\xampp\htdocs\Medlink\
├── .gitignore
├── docs/
│   ├── BACKEND_API_DOCUMENTATION.md
│   └── CANONICAL_DATABASE_BASELINE.md
├── database/
│   ├── backups/
│   │   └── medlink_pre_migration_001.sql     (historical reference; gitignored)
│   └── migrations/
│       └── 001_admin_dashboard_extensions.sql (adds departments.is_active idempotently)
└── backend/
    ├── package.json
    ├── .env                                  (gitignored — real local secrets)
    ├── .env.example                          (placeholders only)
    └── src/
        ├── server.js                         (DB ping check, server boot, graceful shutdown)
        ├── app.js                            (helmet, cors, json limit, rate limiters, routes, error handler)
        ├── config/
        │   ├── env.js                        (env validation, enforces >= 32-byte JWT_SECRET)
        │   └── db.js                         (mysql2/promise pool + withTransaction helper)
        ├── middleware/
        │   ├── auth.middleware.js            (authenticateUser, requirePermission, requireAnyPermission, requireAdmin)
        │   ├── rateLimit.middleware.js       (loginRateLimiter + apiRateLimiter)
        │   └── error.middleware.js           (AppError, notFoundHandler, centralized safe errorHandler)
        ├── utils/
        │   └── validation.js                 (email, password, dates, date ranges, ints, booleans, enums, pagination)
        ├── services/
        │   ├── audit.service.js              (sanitized append-only writer; transactional throw vs non-transactional safe catch)
        │   ├── auditQuery.service.js         (read-only audit log search & inspection)
        │   ├── auth.service.js               (bcryptjs login, HS256 JWT, live DB user/role/permission loader)
        │   ├── departments.service.js        (department CRUD, status toggle, pre-aggregated stats)
        │   ├── roles.service.js              (custom role CRUD, name-based system role protection)
        │   ├── permissions.service.js        (permission listing, role-permission assignment, 7 admin core guards)
        │   ├── users.service.js              (staff CRUD, role assignment, password reset, InnoDB admin locking protocol)
        │   └── dashboard.service.js          (overview, appointments, revenue/receivables, bed occupancy)
        ├── controllers/
        │   ├── auth.controller.js
        │   ├── departments.controller.js
        │   ├── audit.controller.js
        │   ├── roles.controller.js
        │   ├── permissions.controller.js
        │   ├── users.controller.js
        │   └── dashboard.controller.js
        └── routes/
            ├── auth.routes.js
            ├── admin.routes.js
            ├── departments.routes.js
            ├── audit.routes.js
            ├── roles.routes.js
            ├── permissions.routes.js
            ├── users.routes.js
            └── dashboard.routes.js
```

---

## 2. Environment Configuration & Local Startup

Copy `backend/.env.example` to `backend/.env` and configure:

| Variable | Description | Default / Requirement |
| --- | --- | --- |
| `NODE_ENV` | Environment name | `development` |
| `PORT` | Express listen port | `5000` |
| `FRONTEND_ORIGIN` | Allowed CORS origin | `http://localhost:5173` |
| `TRUST_PROXY` | Express proxy trust (`false` locally; set only for known reverse proxy) | `false` |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Existing `medlink` MySQL/MariaDB connection | `DB_NAME=medlink` required |
| `DB_CONNECTION_LIMIT` | MySQL pool size | `10` |
| `JWT_SECRET` | Cryptographically random secret | **Required, >= 32 bytes** (server refuses to boot otherwise) |
| `JWT_EXPIRES_IN` | JWT expiration window | `8h` |

### Startup Commands
```powershell
cd C:\xampp\htdocs\Medlink\backend
npm install
npm run dev   # or: npm start
```
Verify startup: `GET http://127.0.0.1:5000/api/health` returns `{ "status": "ok" }`.

---

## 3. Authentication, JWT & Live Database RBAC

- **Password Verification:** Uses `bcryptjs` (10 salt rounds), compatible with the existing `$2a$` 60-character hashes in `users.password_hash`.
- **Anti-Enumeration Login:** Unknown emails run a dummy `bcryptjs.compare` to equalize timing; unknown emails, wrong passwords, and inactive accounts all return the identical `401` error (`Invalid email or password.`).
- **Minimal JWT Payload:** `{ sub: user.id }` only — **no roles, permissions, or passwords are embedded in the JWT**.
- **Strict Verification:** `jwt.verify` explicitly allows `algorithms: ['HS256']` only.
- **Stateless Logout:** `POST /api/auth/logout` records a logout entry in `audit_logs`. Because JWTs are stateless in Milestones 2–3, the client must discard the token and tokens remain valid until expiration (or until the account is deactivated in MySQL).
- **Live DB RBAC on Every Protected Request:** `authenticateUser` queries `users`, `user_roles`, `roles`, `role_permissions`, and `permissions` on every request. Account deactivation, role changes, and permission updates take effect immediately.
- **Middleware Semantics:**
  - `requirePermission(...codes)`: requires **ALL** specified permission codes (`AND`).
  - `requireAnyPermission(...codes)`: requires **AT LEAST ONE** specified permission code (`OR`).
  - `requireAdmin`: requires DB-loaded `roles` to include `'admin'`.

### Protected System Roles & Core Admin Permissions
- **8 Protected System Roles (matched by verified lowercase name, never hardcoded IDs):** `admin`, `receptionist`, `nurse`, `doctor`, `lab`, `imaging`, `pharmacist`, `cashier` — cannot be renamed or deleted (`403 SYSTEM_ROLE_PROTECTED`).
- **7 Protected Administration Permissions on `admin`:** `users.view`, `users.create`, `users.update`, `users.deactivate`, `roles.manage`, `permissions.manage`, `audit.view` — cannot be removed from `admin` (`400 ADMIN_CORE_PERMISSIONS_REQUIRED`).
- **InnoDB Administrator Locking Protocol:** Every operation capable of deactivating an administrator or removing/replacing their `admin` role acquires locks inside `withTransaction` in a single order (`roles` `'admin'` row `FOR UPDATE` → active admin `users` rows `ORDER BY u.id ASC FOR UPDATE` → target `users` row `FOR UPDATE`), blocking self-lockout (`400 SELF_ADMIN_LOCKOUT`) and last-admin removal (`400 LAST_ADMIN_PROTECTED`) even under concurrent requests.

---

## 4. Complete API Endpoint Summary (35 Implemented Endpoints)

### Health & Authentication (4 Endpoints)

| # | Method & Path | Auth | Guard | Purpose |
| --- | --- | --- | --- | --- |
| 1 | `GET /api/health` | Public | None | Minimal connectivity check (`{ "status": "ok" }` or `503`) |
| 2 | `POST /api/auth/login` | Public | `loginRateLimiter` | Email + password login; returns `{ token, token_type, expires_in, user }` |
| 3 | `GET /api/auth/me` | JWT | `authenticateUser` | Returns live authenticated user profile, roles & permissions |
| 4 | `POST /api/auth/logout` | JWT | `authenticateUser` | Logs logout to `audit_logs` (stateless JWT client discard) |

### Departments (5 Endpoints)

| # | Method & Path | Auth | Guard | Purpose |
| --- | --- | --- | --- | --- |
| 5 | `GET /api/admin/departments` | JWT | `authenticateUser` | List departments (`search`, `type`, `is_active`); includes `stats` only if caller holds `users.view` or `reports.view` |
| 6 | `GET /api/admin/departments/:id` | JWT | `requirePermission('users.view')` | Department profile, stats, and assigned staff (no `password_hash`) |
| 7 | `POST /api/admin/departments` | JWT | `requireAdmin` | Create department (`name`, `type` in `clinical\|lab\|imaging\|pharmacy\|admin`) |
| 8 | `PATCH /api/admin/departments/:id` | JWT | `requireAdmin` | Update department `name` and/or `type` |
| 9 | `PATCH /api/admin/departments/:id/status` | JWT | `requireAdmin` | Activate or deactivate department (`is_active`, optional `reason`) |

### Audit Logs — Strictly Read-Only (2 Endpoints)

| # | Method & Path | Auth | Guard | Purpose |
| --- | --- | --- | --- | --- |
| 10 | `GET /api/admin/audit-logs` | JWT | `requirePermission('audit.view')` | Paginated search/filter (`user_id`, `action`, `table_name`, `record_id`, `from`, `to`, `search`, `page`, `limit`) |
| 11 | `GET /api/admin/audit-logs/:id` | JWT | `requirePermission('audit.view')` | Single audit log record with parsed JSON `old_value`/`new_value` & actor info |

### Roles & Permissions (11 Endpoints)

| # | Method & Path | Auth | Guard | Purpose |
| --- | --- | --- | --- | --- |
| 12 | `GET /api/admin/roles` | JWT | `requirePermission('roles.manage')` | List all roles with `is_protected`, `user_count`, `permission_count` |
| 13 | `GET /api/admin/roles/:id` | JWT | `requirePermission('roles.manage')` | Role details & permissions (+ `users[]` if caller also holds `users.view`) |
| 14 | `GET /api/admin/roles/:id/users` | JWT | `requirePermission('roles.manage', 'users.view')` | List users assigned to a role (no `password_hash`) |
| 15 | `POST /api/admin/roles` | JWT | `requirePermission('roles.manage')` | Create custom role (`name`: 2–50 chars, normalized lowercase) |
| 16 | `PATCH /api/admin/roles/:id` | JWT | `requirePermission('roles.manage')` | Rename custom role (blocks 8 system roles with `403 SYSTEM_ROLE_PROTECTED`) |
| 17 | `DELETE /api/admin/roles/:id` | JWT | `requirePermission('roles.manage')` | Delete unused custom role (blocks system roles `403` & assigned roles `409 ROLE_IN_USE`) |
| 18 | `GET /api/admin/permissions` | JWT | `requirePermission('permissions.manage')` | List all verified permissions (currently 11 in canonical baseline; flat + grouped `by_module`) with assigned `roles[]` *(historically documented as 21)* |
| 19 | `GET /api/admin/roles/:id/permissions` | JWT | `requirePermission('permissions.manage')` | List permissions assigned to a role + `protected_permission_codes` |
| 20 | `PUT /api/admin/roles/:id/permissions` | JWT | `requirePermission('permissions.manage')` | Atomically replace role permissions (`permission_ids[]`, protects 7 admin core perms) |
| 21 | `POST /api/admin/roles/:id/permissions` | JWT | `requirePermission('permissions.manage')` | Assign one (`permission_id`) or multiple (`permission_ids[]`) permissions to a role |
| 22 | `DELETE /api/admin/roles/:id/permissions/:permissionId` | JWT | `requirePermission('permissions.manage')` | Remove one permission from a role (protects 7 admin core perms) |

### User Management (9 Endpoints)

| # | Method & Path | Auth | Guard | Purpose |
| --- | --- | --- | --- | --- |
| 23 | `GET /api/admin/users` | JWT | `requirePermission('users.view')` | Paginated staff list (`search`, `role_id`, `department_id`, `is_active`, `page`, `limit`) |
| 24 | `GET /api/admin/users/:id` | JWT | `requirePermission('users.view')` | Staff profile, department, roles, live permissions, audit event count |
| 25 | `POST /api/admin/users` | JWT | `requirePermission('users.create', 'roles.manage')` | Register staff (`full_name`, `email`, strong `password`, `role_ids[]`, optional `department_id`, `license_no`) |
| 26 | `PATCH /api/admin/users/:id` | JWT | `requirePermission('users.update')` | Update `full_name`, `email`, `department_id`, `license_no` (blocks password/status/roles here) |
| 27 | `PATCH /api/admin/users/:id/status` | JWT | `requirePermission('users.deactivate')` | Activate/deactivate staff (`is_active`, optional `reason`) under InnoDB admin lock |
| 28 | `PUT /api/admin/users/:id/roles` | JWT | `requirePermission('users.update', 'roles.manage')` | Atomically replace user roles (`role_ids[]`) under InnoDB admin lock |
| 29 | `POST /api/admin/users/:id/roles` | JWT | `requirePermission('users.update', 'roles.manage')` | Incrementally assign one (`role_id`) or multiple (`role_ids[]`) roles |
| 30 | `DELETE /api/admin/users/:id/roles/:roleId` | JWT | `requirePermission('users.update', 'roles.manage')` | Remove one role under InnoDB admin lock (user must retain >= 1 role) |
| 31 | `POST /api/admin/users/:id/reset-password` | JWT | `requirePermission('users.update')` | Secure password reset (`new_password`, optional `reason`); never logs password/hash |

### Dashboard Analytics (4 Endpoints)

| # | Method & Path | Auth | Guard | Purpose |
| --- | --- | --- | --- | --- |
| 32 | `GET /api/admin/dashboard/overview` | JWT | `requireAdmin` | Consolidated hospital overview KPIs, department summary, recent audit activity, data availability, unsupported indicators |
| 33 | `GET /api/admin/dashboard/appointments` | JWT | `requireAnyPermission('reports.view', 'appointments.manage')` | Appointment counts & breakdowns by verified 6-value ENUM (`scheduled`, `confirmed`, `checked_in`, `completed`, `cancelled`, `no_show`) |
| 34 | `GET /api/admin/dashboard/revenue` | JWT | `requirePermission('reports.view', 'billing.manage')` | Period invoicing, period collections, period invoice receivables, and as-of total receivables |
| 35 | `GET /api/admin/dashboard/bed-occupancy` | JWT | `requireAnyPermission('reports.view', 'admissions.manage')` | Ward & hospital bed counts by verified ENUM (`available`, `occupied`, `maintenance`, `reserved`) and occupancy % |

---

## 5. Financial Calculation Rules & Assumptions

1. **Payment Classification Assumption:** `payments.method = 'insurance'` identifies insurer settlements; all other existing `payments.method` ENUM values (`cash`, `momo`, `airtel`, `card`, `bank`) are classified as patient collections. *(If finer payer attribution is later required, it will require a separately reviewed schema enhancement.)*
2. **No Double-Counting:** `period_invoicing` aggregates `invoices` alone (`DATE(invoices.created_at)`), `period_collections` aggregates `payments` alone (`DATE(payments.paid_at)`), and receivables join `invoices` to a pre-aggregated subquery of `payments` grouped by `invoice_id` (`DATE(paid_at) <= as_of_date`).
3. **Separate Patient vs. Insurer Receivables & Exact Reconciliation:**
   - `patient_outstanding = GREATEST(i.patient_amount - COALESCE(p.paid_patient, 0), 0)`
   - `insurance_outstanding = GREATEST(i.insurance_amount - COALESCE(p.paid_insurance, 0), 0)`
   - `total_outstanding = patient_outstanding + insurance_outstanding` *(prevents negative balances and ensures a patient overpayment never reduces an insurer receivable)*.
4. **Unsupported Indicators Explicitly Reported:** `refunds`, `credit_notes`, `operating_expenses`, `overdue_ageing`, and `profit_margin` are returned as `status: "unavailable"` rather than fabricated.

---

## 6. Error Handling, Validation, Audit & Rate Limiting

- **Consistent Response Envelope:**
  - Success: `{ "success": true, "data": { ... } }`
  - Error: `{ "success": false, "error": { "code": "ERROR_CODE", "message": "Human-readable message" } }`
- **Common Error Codes:** `400 VALIDATION_ERROR`, `400 SELF_ADMIN_LOCKOUT`, `400 LAST_ADMIN_PROTECTED`, `400 ADMIN_CORE_PERMISSIONS_REQUIRED`, `400 USER_MUST_HAVE_ROLE`, `401 AUTH_REQUIRED`, `401 INVALID_CREDENTIALS`, `401 INVALID_TOKEN`, `401 TOKEN_EXPIRED`, `401 ACCOUNT_INACTIVE`, `403 FORBIDDEN`, `403 ADMIN_REQUIRED`, `403 SYSTEM_ROLE_PROTECTED`, `404 NOT_FOUND`, `409 DUPLICATE_ENTRY`, `409 ROLE_IN_USE`, `429 TOO_MANY_REQUESTS`, `500 INTERNAL_SERVER_ERROR` (never leaks SQL errors or stack traces).
- **Audit Logging:** All mutations write to `audit_logs` inside the same `withTransaction` connection (atomic commit/rollback). Sensitive keys (`password`, `password_hash`, `token`, `jwt`, `authorization`, `secret`) are recursively stripped before JSON serialization. Audit log endpoints are strictly read-only (`GET`).
- **Rate Limiting:** `loginRateLimiter` (10 requests / 15 min per IP on `POST /api/auth/login`) and `apiRateLimiter` (300 requests / 15 min per IP on `/api/*`). Uses an in-memory store for single-instance local development; multi-instance production deployments require a shared store (e.g., Redis).

---

## 7. Example Requests & Responses

### Login (`POST /api/auth/login`)
```json
// Request
{ "email": "admin@stmichel.rw", "password": "YourPassword" }

// 200 Response
{
  "success": true,
  "data": {
    "token": "<HS256_JWT>",
    "token_type": "Bearer",
    "expires_in": "8h",
    "user": {
      "id": 1,
      "full_name": "System Administrator",
      "email": "admin@stmichel.rw",
      "department_id": 1,
      "department_name": "OPD",
      "is_active": true,
      "roles": ["admin"],
      "permissions": ["admissions.manage", "appointments.manage", "... (11 verified in canonical baseline; historically 21)"]
    }
  }
}
```

### Create Staff User (`POST /api/admin/users`)
```json
// Request (Authorization: Bearer <admin_jwt>)
{
  "full_name": "Jane Doe",
  "email": "jane.doe@stmichel.rw",
  "password": "StrongPassword2026!",
  "department_id": 1,
  "license_no": "RW-MD-1042",
  "role_ids": [4]
}
```

---

## 8. Production Readiness Assessment

- **Implemented & Verified (Milestones 2 & 3):** Authentication, HS256 JWT, live DB RBAC, Departments, read-only Audit Logs, Roles & Permissions, User Management (with InnoDB concurrency locking), and Dashboard Analytics (with reconciled per-invoice financials).
- **Not Yet Implemented (Guidebook Modules):** React frontend (Milestone 4+), clinical/pharmacy/lab/imaging/billing/admissions operational CRUD, multi-facility support, refunds/credit notes, operating expenses, HR/payroll, procurement, equipment/assets, notifications, patient/doctor portals, HMIS reporting, and ICSR/AI/IoT modules.
- **Pre-Production Checklist (Required Before Network Deployment):**
  1. Rotate all 8 seeded default user passwords.
  2. Use a dedicated least-privilege MySQL user (not `root` with empty password) and keep `.env` outside source control.
  3. Serve strictly behind HTTPS/TLS and configure `TRUST_PROXY` explicitly for the actual reverse proxy.
  4. Replace in-memory rate-limit store with a shared store (e.g., Redis) if scaling horizontally.
  5. Consider server-side token revocation / refresh tokens if immediate logout invalidation is required.
  6. Schedule automated encrypted MySQL backups and run external penetration / load testing.
