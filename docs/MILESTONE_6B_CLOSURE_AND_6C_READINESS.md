# MEDLINK — Milestone 6B Closure & Milestone 6C Readiness Checklist

**Document Purpose:** Evidence-based closure audit for Milestone 6B (RBAC & Multi-Scope Schema Architecture Design) and formal readiness gate for Stage C2B / Milestone 6C (Database & Security Implementation).  
**Date:** 2026-12-08 *(Formal Milestone 6B Closure Sign-Off; Baseline Audit: 2026-12-07)* | **Mode:** Formal Closure Documentation (No DB/Code Changes)  
**Milestone 6B Technical Status:** **`COMPLETED`** | **Documentation Status:** **`FORMALLY CLOSED`** *(Owner Approval: **`APPROVED`**, `2026-12-08`)*  
**Milestone 6C Implementation Authorization Status:** **`NOT AUTHORIZED`** *(Pending Outstanding 6C Implementation Gates & Separate Explicit 6C Authorization)*

---

## 1. Evidence Inspected & Verification Basis

To avoid assuming completion from prior summary claims alone, all artifacts were classified strictly into **Independently Verified Repository Evidence**, **Conversation-Transcript Evidence Only**, and **Unavailable / Unverified Artifacts**.

### 1.1 Independently Verified Repository & System Artifacts
- [MILESTONE_6A_REVIEW_SUMMARY.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6A_REVIEW_SUMMARY.md) — Milestone 6A review package (**`ACCEPTED`** in final independent read-only review) covering **`33` distinct role entries** (`8` existing protected system roles + `25` proposed guidebook roles, alongside `2` committee `approval_groups` and `2` operational participant groups), `11` canonical permission codes, `6` scope layers, multi-role SoD, `6` approval hierarchies, `Nurse` MAR `dose alert` (`C`), and **`10` unresolved stakeholder decisions**.
- [MILESTONE_6B_ARCHITECTURE_PROPOSAL.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6B_ARCHITECTURE_PROPOSAL.md) — Stage 2 clarified Milestone 6B architecture specification (**`ACCEPTED WITH DOCUMENTED CONDITIONS`** in Third Independent Review) covering `48` tables (`32` canonical [`19` `[EXT]` extended + `13` unchanged, keeping `drugs.stock_qty` unpartitioned until a future Inventory model] + `16` new), explicit `NULL`/`NOT NULL`/`DEFAULT`/`AUTO_INCREMENT` definitions across all `140` `B1–B14` columns (`Sec 1.1`), the `4` Project-Owner Approved Architectural Decisions, `9`-column `NULL DEFAULT NULL` Phase 2 corrections (`Sec 1.2`), `stores.chk_store_fac_dept` removal (`Issue 6.1`), `33`-role reconciliation (`Sec 1A`), scope-first permission evaluation, `users.token_version` + `revoked_tokens`, `medlink_janitor` filtered-view feasibility (`v_expired_revoked_tokens`), `4`-account privilege matrix, `medlink_migrator` lifecycle, Phase 0–5 migration/rollback matrix (`Sec 2E`), backend DML/DDL audit, tail-appended proposed `audit_logs.action` ENUM extension (`'logout'`, `'revoke'`, etc. — not yet implemented), deferred clinical/ERP domain boundaries, and `10` unresolved stakeholder `OPEN DECISION` items (**C2B Execution & Milestone 6C Implementation: `HOLD / NOT AUTHORIZED`**).
- **Verified Database & Staging Baseline (`10.4.28-MariaDB`):**
  - **Stage C2A Completed on `medlink_test` Only:** `medlink_test` verified at **`34` base tables / `42` foreign keys** (`schema_migrations`, `facilities`, and `departments.facility_id` + `uq_dept_id_fac` present).
  - **Production `medlink` Strictly Untouched:** `32` base tables / `40` foreign keys.
  - **Stage 3 (`002_milestone_6_c2b.sql` SQL Synchronization) Completed:** [002_milestone_6_c2b.sql](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/database/migrations/002_milestone_6_c2b.sql) synchronized with all `4` Project-Owner Approved Architectural Decisions (`SHA-256: 568b15d1965c1c2d7f48425e22bf59c83040a375be05bb0e5dd937e5a3b40bea`, verified statically on disk).
  - **Stage 4 (`medlink_test` Preflight) Passed:** Pre-execution checks on `medlink_test` passed prior to Stage 5 execution.
  - **Stage 5 (C2B Execution on `medlink_test` Only — Previously Reported):** Previously reported in its original execution stage as **`37/37` successful DDL statements** (`6` collation conversions + `14` `CREATE TABLE`s + `17` canonical `ALTER TABLE`s) on `medlink_test` only; reported final schema: **`48` tables, `106` foreign keys, `191` indexes, and `16` `CHECK` constraints**; all `64` new C2B foreign keys verified as `RESTRICT`/`RESTRICT`; all `14` newly created C2B tables reported empty; C2A data preservation reported verified.
  - **Stage 5B (Independent Audit — Previously Reported):** Previously reported successful in its original audit stage. *(Audit attribution note: The Stage 1 static closure audit did not connect to `medlink_test` or `medlink` and did not independently recheck the live database.)*
  - **Preserved C2A Rollback Backup:** [medlink_test_stage_c2a_20261208_110558.sql](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/database/backups/medlink_test_stage_c2a_20261208_110558.sql) (`SHA-256: 8546c3b61e248d8f9aff9c477a4627dccbb6cb5dfdb46da9749ce8bbfb4273bf`, verified on disk).
- **Four Project-Owner Approved Architectural Decisions (Stage 2 Applied to Docs; Stage 3 SQL Sync Completed in `002_milestone_6_c2b.sql`):**
  1. `user_permission_denies.reason`: **`VARCHAR(255) NOT NULL`** *(synchronized at `002_milestone_6_c2b.sql:L85`)*.
  2. `patient_guardians.scope_mask`: **`LONGTEXT NULL DEFAULT NULL`** + `CHECK (json_valid(scope_mask))` + **`CHECK (consent_status <> 'active' OR scope_mask IS NOT NULL)`** *(synchronized at `002_milestone_6_c2b.sql:L332, L345–346`)*.
  3. `approval_requests.workflow_snapshot_json`: **`LONGTEXT NOT NULL CHECK (json_valid(workflow_snapshot_json))`** *(matches `002_milestone_6_c2b.sql:L228, L247`)*.
  4. `approval_workflows.min_amount`: **`DECIMAL(18,2) NULL DEFAULT NULL`** *(synchronized at `002_milestone_6_c2b.sql:L150`)*.
- [MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md) — Records all **`10/10` stakeholder policy decisions (`#1–#10`) as `APPROVED` on `2026-12-08`**, while preserving outstanding legal, facility identity, financial configuration, business-role classification, and technical implementation gates.
- [CANONICAL_DATABASE_BASELINE.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/CANONICAL_DATABASE_BASELINE.md) — Verified `32`-table / `40`-FK `medlink` baseline (`10.4.28-MariaDB`), collation split (`26` `utf8mb4_unicode_ci` + `6` `utf8mb4_general_ci`), missing FKs, and documented `ERROR 1558` (`mysql.proc` 20 vs 21 columns).
- `MEDLINK_GUIDEBOOK-1.pdf` (pp. 1–173, DIRECA Company Ltd) — Functional requirements extracted in Milestone 6A across Modules 1–24.
- Backend security & test files inspected directly: [auth.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/auth.service.js), [users.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/users.service.js), [roles.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/roles.service.js), [permissions.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/permissions.service.js), [audit.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/audit.service.js), [auth.middleware.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/middleware/auth.middleware.js), [package.json](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/package.json), [regression.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/regression.test.js), [security.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/security.test.js), [mariadb.integration.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/integration/mariadb.integration.test.js), and [001_admin_dashboard_extensions.sql](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/database/migrations/001_admin_dashboard_extensions.sql).
- Database backup files verified on disk (`database/backups/`): `medlink_stage1_20261207_102826.sql`, `medlink_stage1_clean_20261207_102844.sql`, and `mysql_system_stage1_20261207_102826.sql`.
- Git inspection (`git branch -vv`, `git log -n 5 --oneline`, `git status -sb`).

### 1.2 Conversation-Transcript Evidence Only (Not Committed/Saved in `docs/`)
- Stage 3B & Stage 3C execution logs (`2026-12-07T20:19–20:38+02:00`) and Stage 3C Read-Only Independent Final Review exist in `<appDataDir>/brain/7c36245e-c0f1-46ad-a822-fdb38657fd6c/.system_generated/logs/transcript_full.jsonl` (`L838`, `L844`, `L848`, `L858`).

### 1.3 Unavailable / Pending Milestone 6C Artifacts (Outside 6B Closure Scope)
- **No persisted Stage 3A, Stage 3B, or Stage 3C report files** exist anywhere under `docs/` or the repository tree (available only in conversation logs).
- **Milestone 6C Phase 3–5 Runtime & Hardening Remains Unexecuted (`NOT AUTHORIZED`):** `Facility #1` backfill, `user_roles` scope expansion, `v_expired_revoked_tokens`, `medlink_app`/`medlink_janitor`/`medlink_migrator` privilege separation, `users.service.js` soft-revocation refactor, and `audit_logs` hash-chaining/ENUM updates are Milestone 6C scope (not part of Milestone 6B schema expansion).

---

## 2. Tracker: 10 Stakeholder Policy Decisions (`10/10 APPROVED` on `2026-12-08`)

*(All `10` stakeholder policy decisions were approved on `2026-12-08` and recorded in [MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md). Approval of these policies does **not** authorize Milestone 6C execution; outstanding implementation gates are preserved below.)*

| # | Decision Topic | Approved Option (`2026-12-08`) | Preserved Milestone 6C Implementation Gates |
|---|---|---|---|
| 1 | **Cashier / Receptionist / Accountant separation** | **APPROVED — Option A** | Seed role permissions, auditable secondary `cashier` assignment, and `sod_conflict_rules` blocking self-reconciliation/self-approval. |
| 2 | **Main/Clinical Storekeeper, Blood Bank & HMIS** | **APPROVED — Option C** | Enforce facility/department/store scoping, auditable secondary `blood_bank_staff`, and read-only clinical posture for `hmis_officer`. |
| 3 | **Monetary approval thresholds (RWF)** | **APPROVED — Option C** *(no fixed RWF amounts)* | **Gate:** Finance Management must configure actual RWF thresholds; `7`-day anti-splitting & void/refund controls required. |
| 4 | **Multi-facility patient sharing vs isolation** | **APPROVED — Option B** *(MPI + isolated records)* | Implement minimal demographic lookup, reversible merges, 4 controlled cross-facility mechanisms, and exclusion of `restricted`/`confidential`/`sealed`. |
| 5 | **Launch topology & `admin` default scope** | **APPROVED — Option A** *(provisional: St. Michel)* | **Gate:** Official `Facility #1` name and facility code must be confirmed before Phase 3 seed/backfill. |
| 6 | **Emergency override eligibility, TTL & review** | **APPROVED — Option A** | `4h` clinical TTL (1 renewal), `24h` billing follow-up only (never extending clinical access), `48h` non-self review, MD escalation. |
| 7 | **De-privileging technical `admin`** | **APPROVED — Option A** *(6 clarifications)* | Preserve global definitions of the 4 operational permissions; remove from `admin` only after operational roles/users are provisioned & verified. |
| 8 | **Patient/guardian KYC & legal majority** | **APPROVED — Option A** *(legal gate)* | **Gate:** Rwandan legal counsel must confirm statutory majority age, consent rules, emancipated-minor exceptions, and guardian documentation before implementing legal/auto-expiry rules. |
| 9 | **Sensitive-read audit, dedup & hash-chain** | **APPROVED — Option A, Strengthened** *(legal gate)* | **Gates:** Rwandan legal counsel must confirm statutory audit retention; `session_jti` must be stored/tested before 60s view dedup; design external integrity anchoring alongside `prev_hash`/`entry_hash`. |
| 10 | **Protected system roles vs customizable roles** | **APPROVED — Option A** *(classification gate)* | **Gate:** Resolve protected/template/custom classification for `Accountant`, `Main Storekeeper`, `Clinical Storekeeper`, `Blood Bank Staff`, `HMIS Officer`, and other business roles before implementation. |

---

## 3. Milestone 6A Verification (`ACCEPTED`)

**Milestone 6A Independent Review Status: `ACCEPTED`**  
*([MILESTONE_6A_REVIEW_SUMMARY.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6A_REVIEW_SUMMARY.md) passed its final strictly read-only independent acceptance verification against `MEDLINK_GUIDEBOOK-1.pdf` (`173` pages), [CANONICAL_DATABASE_BASELINE.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/CANONICAL_DATABASE_BASELINE.md), [MILESTONE_6B_ARCHITECTURE_PROPOSAL.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6B_ARCHITECTURE_PROPOSAL.md), and commit `033ef51`. **Scope note:** Architectural acceptance of the `6A` documentation package does **not** approve the `10` open client policy decisions and does **not** authorize Milestone 6C implementation.)*

| Matrix Component | Verified Coverage in `MILESTONE_6A_REVIEW_SUMMARY.md` | Independent Review Status |
|---|---|---|
| **Role definitions (`33` entries)** | `8` existing protected DB roles + `25` proposed guidebook roles (explicitly separating `inventory_manager`, `director_of_finance`, `accountant`, `hr_officer`, `hr_manager`, `biomedical_engineer`, `maintenance_supervisor`, `it_officer`, `clinical_director`, `ward_staff`, `customer_care_officer`, `hmis_officer`, provisional `blood_bank_staff`, etc.) plus `2` committee `approval_groups` and `2` operational participant groups. | **`ACCEPTED`** *(verified `33/33` unique entries, `0` missing/duplicate)* |
| **Module / action permissions** | All `33` rows carry `Scope` + all `7` action columns (`V`, `C`, `U`, `Deact`, `Del/Void`, `Ap/Rj`, `Ex`); `Nurse` `dose alert (p.14)` correctly under `C`; `11` canonical permission codes and `8` protected roles unchanged. | **`ACCEPTED`** *(proposed 6B taxonomy/ENUM marked non-existing)* |
| **Facility, department & store scopes** | `6` scope layers (`own`, `assigned`, `proxy`, `department`/`store`, `facility`, `org_wide`), transfer revocation, contract expiration rules, and explicit `*(confirm)*` markers where guidebook leaves `Fac` vs `Org` open. | **`ACCEPTED`** |
| **Multiple-role rules** | Explicit additive scoped union without hidden escalation, per-facility scoping, and SoD combination blocking. | **`ACCEPTED`** |
| **Approval hierarchies & SoD** | All `6` workflow chains (Requisitions, Procurement/PO/GRN/Payment, Assets/Maintenance/Disposal, Finance/Expenses/Refunds, HR/Payroll, Clinical/Transfers/Blood Bank/HMIS/Audit) and `initiator != approver`. | **`ACCEPTED`** *(policy approvals `#1–#3`, `#6` still pending client sign-off)* |
| **Patient & caregiver privacy** | `Patient` own-only portal isolation, `Guardian` proxy `scope_mask` & `expires_at`, Lab/Imaging minimal clinical context, financial/admin chart restrictions, anonymous feedback privacy (`M19 p.112`). | **`ACCEPTED`** *(KYC & legal majority `#8` still pending client sign-off)* |
| **System administrator boundaries & 10 open decisions** | Non-clinical default (`M21 p.128`), `audit_logs` immutability, preservation of Milestone 5B core-7 & locking rules, and all **`10` distinct stakeholder decisions (`#1–#10`)** preserved individually & unresolved. | **`ACCEPTED`** *(policy decisions `#1–#10` remain unapproved)* |

---

## 4. Milestone 5B & Stage 3C Evidence Verification

| Verification Area | Independently Verified Repository Evidence | Transcript-Only Evidence / Known Limitations | Verification Verdict |
|---|---|---|---|
| **Security implementation acceptance** | Hardened services committed locally on `main` at `033ef5179a541b6256333a19c62c4a861e033e05` (`auth.service.js`, `users.service.js`, `roles.service.js`, `permissions.service.js`, `audit.service.js`, `auditQuery.service.js`, `departments.service.js`, `auth.middleware.js`, `validation.js`). | Transcript `L858` (`2026-12-07T20:38`) records Stage 3C Read-Only Review **`ACCEPT`**. No Stage 3A/3B/3C report markdown files exist in `docs/`. | **VERIFIED & COMMITTED LOCALLY (`033ef51`)** *(No `docs/` Stage 3 report file)* |
| **Stage 3A / 3B / 3C test results** | Test suites exist on disk (`regression.test.js`, `security.test.js`, `mariadb.integration.test.js` [`1183` lines]). | Transcript `L838`/`L844` (`2026-12-07T20:34–20:35`) record `npm run test:integration` **`8/8 pass`** (`medlink_test`) and `npm test` **`21/21 pass`** (`mockDb.js`), `git diff --check` `0`. Not re-run after Milestone 6A/6B docs (`Do not run tests that write to any database`); no persisted report files in `docs/`. | **TRANSCRIPT-VERIFIED ONLY** *(Stage 3A/3B/3C report files missing from repo)* |
| **Last-active-administrator protection** | Verified in [users.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/users.service.js) and [mariadb.integration.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/integration/mariadb.integration.test.js#L554-L633) (`SELF_ADMIN_LOCKOUT`, `ADMIN_REQUIRED`, `activeAdmins === 1`). | Stage 3C Review (`L858` Sec 2) explicitly noted `LAST_ADMIN_PROTECTED` branch acts as defense-in-depth behind `ACCOUNT_INACTIVE` / `ADMIN_REQUIRED` / `SELF_ADMIN_LOCKOUT` precedence. | **VERIFIED IN CODE & TESTS** |
| **Concurrent administrator changes** | Verified Races A (mutual deactivation), B (mutual admin-role removal), and C (mixed) in `mariadb.integration.test.js:L635-L795`. | Stage 3C Review (`L858` Sec 3) noted minor timing sensitivity on Race A/C `blockedAudit` count if loser hits middleware `401` before entering transaction, and Race C checks status without `error.code`. | **VERIFIED (WITH MINOR TEST CAVEATS)** |
| **Permission mutation & lock-order safety** | Verified 4-step ascending InnoDB lock protocol (`roles` → `users` → `user_roles` → `role_permissions`) in `users.service.js` & `permissions.service.js` plus 4-iteration AB-BA test (`200`/`200` + DB state checks) in `mariadb.integration.test.js:L856-L908`. | Passed `8/8` in `L838`; must be re-verified after 6C `user_roles` index evolution. | **VERIFIED FOR CURRENT BASELINE** |
| **JWT revocation & in-memory limitations** | Directly verified in [auth.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/auth.service.js#L10-L18): `revokedJtis` and `userTokenGenerations` are **in-memory process Maps only**—lost on server restart and unsynchronized across instances. | Single-instance logout/reset/reactivation passes in tests, but **persistent revocation (`users.token_version` + `revoked_tokens`) is NOT implemented until Milestone 6C**. | **KNOWN LIMITATION CONFIRMED** |
| **Audit persistence & rollback behavior** | `audit.service.js` writes via standalone `pool.execute` (`INSERT INTO audit_logs`), persisting blocked attempts outside rolled-back service transactions. | `auth.middleware.js` pre-service `401` rejections do not emit audit records; runtime DB user has not yet been restricted to `SELECT, INSERT` on `audit_logs` (`6C` scope). | **VERIFIED FOR CURRENT SERVICE LAYER** |
| **Git working-tree status** | Verified directly via `git status -sb` & `git log -n 3`: Milestone 5B (`11` modified `backend/` files + `4` `backend/tests/` entries) is committed locally at **`033ef5179a541b6256333a19c62c4a861e033e05`** (`main...origin/main [ahead 2]`, unpushed). Only the `3` untracked `docs/MILESTONE_6*` files remain uncommitted. | Zero modified tracked files and zero staged files exist. | **COMMITTED ON `main` (UNPUSHED; 3 DOCS UNTRACKED)** |

---

## 5. Milestone 6B Technical Validation Gates Checklist

*(All Milestone 6B gates are currently **`DESIGNED — NOT EXECUTED`** because Milestone 6B is strictly read-only.)*

| # | Technical Validation Gate | Design Specification Status | Execution / Verification Status | Blocking Reason / Notes |
|---|---|---|---|---|
| 1 | **48-table architecture matrix verified** (`32` canonical [`19` `[EXT]` extended + `13` unchanged] + `16` new tables; exact `[EXT]` specs in `Sec 1.2`) | **SPECIFIED** (`MILESTONE_6B_ARCHITECTURE_PROPOSAL.md` `Sec 1.1`, `1.2`, `2B`) | **NOT EXECUTED** | DDL has not been created or tested against MariaDB `medlink_test`. |
| 2 | **MariaDB `10.4.28` compatibility** (`INT(11)` signed FKs, `MATCH SIMPLE` + `CHECK` pairings, `PERSISTENT` generated columns, zero routines/triggers under `ERROR 1558`) | **SPECIFIED** (Issue 2 & Issue 6) | **NOT TESTED** | Must execute DDL & negative `CHECK`/`FK` tests in isolated `medlink_test`. |
| 3 | **`medlink_janitor` filtered-view security** (`v_expired_revoked_tokens` compatibility on `10.4.28` vs direct `revoked_tokens` fallback + compensating controls) | **SPECIFIED** (Sec 2A) | **NOT TESTED** | Unverified whether `DELETE FROM v_expired_revoked_tokens ORDER BY ... LIMIT 5000` executes cleanly on `10.4.28-MariaDB`. |
| 4 | **Janitor cannot directly delete from `revoked_tokens`** | **SPECIFIED** (`1142` denial test in Sec 2A) | **NOT TESTED** | Requires creating `medlink_janitor` & filtered view in `medlink_test` staging. |
| 5 | **Janitor cannot delete unexpired tokens through view** (`expires_at > UTC_TIMESTAMP()` preserved) | **SPECIFIED** (Sec 2A) | **NOT TESTED** | Requires live `10.4.28` `VIEW` `WHERE`-merge verification. |
| 6 | **Locked `medlink_migrator` works as view definer** (`ACCOUNT LOCK` keeps definer `DELETE` intact) | **SPECIFIED** (Sec 2A & 2C) | **NOT TESTED** | Must verify `SQL SECURITY DEFINER` view execution while `medlink_migrator` is `ACCOUNT LOCK`ed on `10.4.28`. |
| 7 | **View remains valid after credential rotation** | **SPECIFIED** (Sec 2C) | **NOT TESTED** | Must test password rotation of `medlink_migrator` without `DROP`/`REVOKE` and verify `v_expired_revoked_tokens` remains valid. |
| 8 | **4-account privilege separation** (`medlink_app`, `medlink_migrator`, `medlink_tester`, `medlink_janitor`; zero cross-DB/`mysql`/global privileges) | **SPECIFIED** (Sec 2B & Issue 5) | **NOT TESTED** | Legacy `10.1.8` `mysql.user` schema (`ERROR 1558`) requires staging validation of explicit table-level `GRANT` provisioning. |
| 9 | **`user_roles` soft-revocation refactor completed before `DELETE` removal** (`users.service.js:845, 1070`) | **SPECIFIED GATE** (Sec 2D) | **NOT IMPLEMENTED** | Source code still executes `DELETE FROM user_roles`; removing `DELETE` privilege right now would break user role edits. |
| 10 | **Facility & department ownership constraints** (`(id, facility_id)` composite keys & FKs on `departments`, `wards`, `stores`, `user_roles`, `approval_*`) | **SPECIFIED** (Issue 2) | **NOT TESTED** | Requires DDL creation and `ER_NO_REFERENCED_ROW_2` negative testing in `medlink_test`. |
| 11 | **Foreign-key & collation pre-checks** (orphan audit on 9+ baseline missing FKs; `utf8mb4_general_ci` → `utf8mb4_unicode_ci` collision check) | **SPECIFIED** (Issue 8) | **NOT EXECUTED** | Read-only orphan/collation diagnostic queries have not yet been run against a cloned `medlink` snapshot in `medlink_test`. |
| 12 | **Migration & rollback safety** (Phases 0–5 dry-run, cold `mysqldump` omitting `--routines`/`--events`, DDL implicit-commit checkpoints & irreversibility gates) | **SPECIFIED** (`Issue 8` & `Sec 2E` Phase 0–5 Matrix) | **NOT EXECUTED** | Full Phase 0–5 dry-run and restore timing on `medlink_test` remain unperformed. |

---

## 5A. Deferred Clinical & ERP Domain Boundaries (Outside C2B / Milestone 6B)

*(Milestone 6B delivers RBAC, multi-facility/store scoping, approval governance, session revocation, and portal consent infrastructure across `48` tables. The following `11` clinical and ERP workflow domains observed in `MEDLINK_GUIDEBOOK-1.pdf` and the `18` `References.zip` prototype screenshots are **explicitly excluded from Stage C2B** and require separate post-6B domain-module schema designs after stakeholder sign-off.)*

| # | Deferred Domain Area | Current Canonical Gap / Prototype Evidence | Dependencies on Milestone 6B & Target Design Phase |
|---|---|---|---|
| 1 | **Admission requests & ward/bed assignment** | Canonical `admissions` (`id, patient_id, bed_id, status ENUM('admitted','discharged','transferred'), admitted_at`) lacks `'requested'`, `visit_id`, `ward_id`, and `requested_by` shown in `consultation.php` (`Request Patient Admission`) & `Admission Requests`. | Requires `facilities`, `ward_staff` role, `(bed_id, facility_id)` FK (`Phase 3`) → **Milestone 6D Clinical** |
| 2 | **Patient next-of-kin & emergency contacts** | Canonical `patients` lacks `Next of Kin Full Name`, `Emergency Contact`, and `Relationship`; `patient_guardians` models portal `users` proxies (`guardian_user_id NOT NULL`), not walk-in emergency contacts. | Independent of portal `patient_guardians` → **Milestone 6D Patient Domain** |
| 3 | **Unknown-identity emergency intake & identity linking** | Canonical `patients.{full_name, sex, date_of_birth}` are `NOT NULL`; lacks temporary unknown-ER identity record and post-stabilization merge/link audit trail. | Pairs with `break_glass_overrides` (`B14`) & `#6` policy → **Milestone 6D Emergency** |
| 4 | **Nursing procedures & consumables** | `procedures.php` (`+ Add Procedure`, `+ Add Medication`, `+ Add Consumable` → invoices) has no procedure-execution or consumable-issue tables beyond `service_orders`/`prescriptions`. | Requires `B1 stores`, `drugs` store-stock redesign → **Milestone 6D/6E Nursing & Inventory** |
| 5 | **Room & ward hierarchy** | Canonical `beds` lacks `room` hierarchy (`Observation Ward / ROOM 1 / Bed ROOM 1.01`) and `cleaning_required` status (`dashboard.service.js`). | Requires `wards.uq_ward_id_fac` / `beds.uq_bed_id_fac` (`Phase 3`) → **Milestone 6D Inpatient** |
| 6 | **Inventory & stock management** | Canonical `drugs.stock_qty` remains unpartitioned (`MILESTONE_6B_ARCHITECTURE_PROPOSAL.md:L79`); missing store balances, batches/expiry, bin movements, and storekeeper custody UIs. | Requires `B1 stores`, `B5–B10` approvals, `#2` policy → **Milestone 6E Inventory** |
| 7 | **Procurement & purchase requisitions** | `0` tables exist for `purchase_requisitions`, `rfqs`, `suppliers`, `purchase_orders`, or `grns` targeted by polymorphic `approval_requests`. | Requires `B4–B10` (`sod_conflict_rules`, `approval_*`), `#3` RWF tiers → **Milestone 6E Procurement** |
| 8 | **Assets, maintenance & biomedical equipment** | `0` tables exist (`dashboard.service.js` marks `equipment_downtime` unavailable); missing `assets`, `work_orders`, and `asset_disposals` for `asset_officer`, `biomedical_engineer`, `maintenance_supervisor`, and `it_officer`. | Requires `B4–B10`, `#10` role protection → **Milestone 6E Assets** |
| 9 | **HR & payroll** | `users` stores login identity only (`dashboard.service.js` marks `staff_attendance` unavailable); missing contracts, attendance, leave requests, and 3-way SoD payroll runs. | Requires `users.access_expires_at` (`C1`), `B4–B10`, `#3`/`#10` → **Milestone 6E HR/Payroll** |
| 10 | **Expenses, general ledger, refunds & credit notes** | `dashboard.service.js` explicitly marks `refunds`, `credit_notes`, `operating_expenses`, `due_date`, and `profit_margin` unavailable; missing CoA/GL, `proforma`, `Reconcile`, and dependent Principal Phone/Employer fields. | Requires `C15–C16`, `B4–B10`, `#1`/`#3` → **Milestone 6E Finance** |
| 11 | **HMIS & external facility referrals** | `visits` lacks inbound referral-source fields (`Referred from`); missing HMIS indicator batch/validation/export tables alongside `C14 transfers` enhancements. | Requires `C14 transfers`, `#2` (`hmis_officer` packaging) → **Milestone 6D/6F HMIS** |

### Intentionally Superseded Prototype Behaviors *(Security & Compliance Override)*
- **Unrestricted Administrator Clinical/Billing Access:** Prototype screenshots show `System Administrator (ADMIN)` accessing Registration, Consultations, Medications, Emergency Treatment, and Invoicing. Milestone 6B intentionally supersedes this per Guidebook M21 (`pp. 128, 134`): `admin` is technical-only (`users.*`, `roles.manage`, `permissions.manage`, `audit.view`) with zero automatic clinical chart access.
- **Direct Record Deletion (`patients`, `invoices`, `payments`, `visits`, `audit_logs`):** Prototype screenshots depict delete buttons on patient lists and invoicing. Milestone 6B intentionally forbids `DELETE` for `medlink_app` across patient, clinical, billing (`invoices`, `payments`), visit, and immutable audit (`audit_logs`, `approval_actions`) tables (`ON UPDATE RESTRICT ON DELETE RESTRICT`).

---

## 6. Git & Change-Control Readiness

- **Current Branch & Commit:** Branch `main` at **`033ef5179a541b6256333a19c62c4a861e033e05`** (`Milestone 5B (Stages 2–3C): Hardening RBAC, InnoDB Concurrency, Session Revocation & MariaDB Tests`), parent `1d75dc2151edcb1821263bfa3edbd02ee325b11d` (*Milestone 5A: Document verified 32-table canonical database baseline*), **`ahead 2`** of `origin/main` (`51e0b62`). Not pushed to remote.
- **Working Tree Status:** **ZERO modified tracked files / ZERO staged files.** All `11` Milestone 5B `backend/` code files and `4` `backend/tests/` entries are checkpointed in `033ef51`. Four untracked Milestone 6 files exist on disk:
  - `docs/MILESTONE_6A_REVIEW_SUMMARY.md` (**`ACCEPTED`**)
  - `docs/MILESTONE_6B_ARCHITECTURE_PROPOSAL.md` (**`ACCEPTED WITH DOCUMENTED CONDITIONS`**; Stage 2 clarified)
  - `docs/MILESTONE_6B_CLOSURE_AND_6C_READINESS.md` *(this checklist — Stage 2 synchronized)*
  - `database/migrations/002_milestone_6_c2b.sql` *(unexecuted; **requires Stage 3 SQL synchronization** for Decisions 1, 2, and 4)*
- **Backups / Checkpoints Available:** Four `database/backups/` SQL snapshots verified (`medlink_stage1_20261207_102826.sql`, `medlink_stage1_clean_20261207_102844.sql`, `medlink_test_stage_c1_20261208_000644.sql`, and C2A baseline **`medlink_test_stage_c2a_20261208_110558.sql`**, `SHA-256: 8546c3b61e248d8f9aff9c477a4627dccbb6cb5dfdb46da9749ce8bbfb4273bf`), alongside local checkpoint commit `033ef5179a541b6256333a19c62c4a861e033e05`.

---

## 7. Final Closure & Milestone 6C Readiness Decision

### 7.1 Clear Separation of Governance Gates
1. **Milestone 6B Technical Completion (`medlink_test` Only):** Stage 3 SQL synchronization (`002_milestone_6_c2b.sql`, SHA-256 `568b15d1965c1c2d7f48425e22bf59c83040a375be05bb0e5dd937e5a3b40bea`), Stage 4 preflight, Stage 5 C2B execution (previously reported as `37/37` DDL statements on `medlink_test` only; `48` tables, `106` FKs [`64/64` new FKs `RESTRICT`/`RESTRICT`], `191` indexes, `16` `CHECK`s, `14` new tables empty, C2A data preserved), and Stage 5B independent audit were previously reported complete in their original execution/audit stages. Production `medlink` remains untouched (`32` tables, `40` FKs) and C2A backup `8546c3b61e248d8f9aff9c477a4627dccbb6cb5dfdb46da9749ce8bbfb4273bf` is preserved.
2. **Milestone 6B Formal Closure Sign-Off:**
   - **Milestone:** `6B — C2A/C2B Architecture and Test Database Migration`
   - **Technical status:** `COMPLETED`
   - **Documentation status:** `FORMALLY CLOSED`
   - **Owner approval:** `APPROVED`
   - **Owner approval date:** `2026-12-08`
   - **Closure scope:** Architecture, migration synchronization, test-database execution evidence, independent audit evidence, and approved stakeholder decisions (`10/10` policy decisions recorded in `docs/MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md`).
   - **Evidence Basis:** This closure relies on the previously documented Stage 3, Stage 4, Stage 5, and Stage 5B evidence, preserving the distinction between previously reported live `medlink_test` results (`37/37` DDL statements, `48` tables, `106` FKs, `191` indexes, `16` `CHECK`s, `64/64` `RESTRICT`/`RESTRICT`, `14` new tables empty, C2A data preserved) and the latest static verification (`002_milestone_6_c2b.sql` SHA-256 `568b15d1965c1c2d7f48425e22bf59c83040a375be05bb0e5dd937e5a3b40bea`, C2A backup SHA-256 `8546c3b61e248d8f9aff9c477a4627dccbb6cb5dfdb46da9749ce8bbfb4273bf`).
   - **Preserved Governance Boundaries:** (1) Milestone 6B is formally closed; (2) Milestone 6C remains `NOT AUTHORIZED`; (3) no database access or SQL execution is authorized; (4) no production deployment is authorized; (5) no application implementation is authorized; (6) no Git commit or push is authorized; (7) all outstanding 6C implementation gates remain documented below.
3. **Milestone 6C Implementation Readiness (`NOT READY` — Genuine 6C Gates Preserved):**
   - Official `Facility #1` name and facility code confirmation (`#5`).
   - Rwandan legal counsel confirmation for guardian/consent rules (`#8`).
   - Rwandan legal counsel confirmation of statutory audit retention (`#9`).
   - Business-role classification (`Accountant`, `Main Storekeeper`, `Clinical Storekeeper`, `Blood Bank Staff`, `HMIS Officer`, etc.) (`#10`).
   - Finance Management's monetary threshold configuration (`#3`).
   - `session_jti` implementation and testing (`#9`).
   - External audit-integrity anchoring design alongside `prev_hash`/`entry_hash` (`#9`).
   - `medlink_janitor` compatibility verification on MariaDB `10.4.28`.
   - Required `users.service.js` (`L845`, `L1070`) soft-revocation refactor prior to Phase 5 `DELETE` privilege removal.
   - Formal scope approvals for later milestones (`6D–6F`) where applicable.
4. **Milestone 6C Execution Authorization:** **`NOT AUTHORIZED`** — requires separate explicit owner authorization after Milestone 6B closure and resolution of the 6C implementation gates.
