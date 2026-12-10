# MEDLINK — Milestone 6C Consolidated Owner Decision Package (Stage 2C)

**Document Purpose:** Single consolidated governance package presenting every remaining owner decision, external confirmation, and technical readiness blocker required prior to Milestone 6C implementation authorization.
**Date:** 2026-12-08 | **Mode:** Documentation Preparation Only (`NO IMPLEMENTATION AUTHORIZED`)
**Authoritative Baseline Sources:**
- [MILESTONE_6B_CLOSURE_AND_6C_READINESS.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6B_CLOSURE_AND_6C_READINESS.md) *(Milestone 6B Formally Closed `2026-12-08`)*
- [MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md) *(`10/10` Policy Decisions Approved `2026-12-08`)*
- [MILESTONE_6A_REVIEW_SUMMARY.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6A_REVIEW_SUMMARY.md) *(`33` Roles: `8` Existing + `25` Proposed)*
- [MILESTONE_6B_ARCHITECTURE_PROPOSAL.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6B_ARCHITECTURE_PROPOSAL.md)

---

## 1. Approved Baseline (`10/10` Stakeholder Policy Decisions — Preserved Exact Meaning)

All `10` policy decisions below are **`APPROVED`** (`2026-12-08`) in [MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/MILESTONE_6C_STAKEHOLDER_DECISION_REGISTER.md). Approved **policies** are distinct from **proposed implementation details** (such as `[PROPOSED]` granular permission slugs, which are not yet implemented in the database).

| # | Approved Option | Exact Approved Policy Scope *(Summary Preserved)* |
|---|---|---|
| **1** | **Option A** | Receptionists handle registration/appointments/visits/queues by default; authorized receptionists may receive an explicit, auditable secondary `cashier` role; `cashier` collects payments/receipts; `accountant` remains separate for reconciliations/adjustments; no self-reconciliation/self-approval; audit controls enforced. |
| **2** | **Option C** | `Main Storekeeper` (standalone, facility + main store, no clinical access), `Clinical Storekeeper` (standalone, facility + clinical store/dept, no clinical privileges), `Blood Bank Staff` (dedicated restricted role assignable as explicit auditable secondary role to authorized lab staff; general `lab` never auto-grants blood bank), `HMIS Officer` (standalone, no clinical-record modification). |
| **3** | **Option C** | Hybrid financial approval model without fixed RWF thresholds: org-wide ceilings + facility-specific delegated limits; configurable workflows; `NULL` bounds never bypass mandatory multi-step routing; `7`-day anti-splitting window; independent verification for same-day voids; 2-step approval for post-settlement refunds excluding collector; non-blocking emergency clinical care. |
| **4** | **Option B** | Shared MEDLINK patient identity (MPI) with minimal demographic lookup (no clinical/financial/sensitive exposure); facility-isolated clinical & financial records by default; 4 controlled cross-facility access paths (authorized referral/transfer, active revocable patient/guardian consent, explicit multi-facility auth, logged `cross_facility_chart` break-glass); `restricted`/`confidential`/`sealed` excluded from automatic sharing; reversible auditable merges. |
| **5** | **Option A** | Single-facility launch provisionally named **St. Michel** (official name & code must be confirmed before implementation) with multi-facility-ready architecture; `admin@stmichel.rw` receives `org_wide` technical-only scope (no clinical/billing/unrestricted operational access); new admins default to `facility` scope; records remain facility-isolated. |
| **6** | **Option A** | Clinical break-glass (`cross_dept_chart`/`cross_facility_chart`): doctors & authorized triage nurses, `4h` TTL, max `1` renewal with new reason. Emergency billing (`emergency_billing`): doctor, triage nurse, or explicitly authorized ER receptionist/cashier (naming responsible clinician); `24h` billing follow-up window only (never extending clinical access). Mandatory `48h` non-self review (`clinical_director`/`department_head` for clinical; `director_of_finance`/`accountant` for billing), MD escalation, immutable audit. |
| **7** | **Option A** *(6 clarifications)* | Remove `reports.view`, `appointments.manage`, `billing.manage`, `admissions.manage` from `admin` **only** (preserve global catalog definitions); retain `7` core admin permissions + `requireAdmin` on department mutations; replace `requireAdmin` on operational overview & redirect technical `admin` (e.g. `/admin/users`); require independent approver + reason + expiry + audit for temp elevation; preserve `SELF_ADMIN_LOCKOUT`/`LAST_ADMIN_PROTECTED` with controlled recovery; provision & verify operational roles/users before removing permissions from `admin`. |
| **8** | **Option A** | Mandatory `staff_kyc` at launch; `nida_otp`/`upid_otp` deferred; temporary child ID reconciliation; supporting docs for court/POA guardians; `emergency_designated` bounded to active emergency episode; immediate revocation & `scope_mask` enforcement; **do not** invent statutory majority/consent age or auto-expiry (**Legal Gate**). |
| **9** | **Option A, Strengthened** | Audit sensitive reads, cross-facility lookups/reads, `restricted`/`confidential`/`sealed` access, downloads, exports, prints, shares, and break-glass; never deduplicate downloads/exports/prints/shares/cross-facility/break-glass/sensitive-class reads; optional `60s` routine `view` dedup only after `session_jti` is stored & tested (`(user_id, session_jti, facility_id, table_name, record_id, purpose)`); Phase 4 `prev_hash`/`entry_hash` + external anchoring design; DB-only hash limitation documented; **do not** invent statutory retention (**Legal Gate**). |
| **10** | **Option A** | Preserve `8` existing protected system roles (`admin`, `receptionist`, `nurse`, `doctor`, `lab`, `imaging`, `pharmacist`, `cashier`) & Decision #7's `7` core admin permissions; allow editable templates & facility-scoped custom roles respecting `UNIQUE(roles.name)` (no schema change without separate approval); enforce SoD & anti-self-elevation; time-bound delegations; **do not** auto-classify business roles (**Classification Gate**); custom roles cannot grant HMIS clinical-write or automatic `lab`->`blood_bank` access; audit all role lifecycle events. |

---

## 2. Decision `OD-1` — Classification of the 25 Proposed Roles (`Decision #10` Gate)

**Owner Decision Status:** **`OWNER APPROVED`** *(Conservative Classification — `2026-12-08`)*  
**Approved Summary:**
- **Existing Protected System Roles (`8`, Preserved):** `admin`, `receptionist`, `nurse`, `doctor`, `lab`, `imaging`, `pharmacist`, `cashier`.
- **Approved Additional Protected System Roles (`6`):** `managing_director`, `clinical_director`, `director_of_finance`, `auditor`, `patient`, `guardian`.
- **Approved Editable System Templates (`19`):** `board_member`, `department_head`, `ward_staff`, `blood_bank_staff`, `accountant`, `hr_officer`, `hr_manager`, `inventory_manager`, `main_storekeeper`, `clinical_storekeeper`, `procurement_officer`, `asset_officer`, `biomedical_engineer`, `maintenance_supervisor`, `it_officer`, `records_officer`, `insurance_officer`, `customer_care_officer`, `hmis_officer`.
- **Additional Approved Governance Requirements:**
  1. Preserve all `8` existing protected system roles (`PROTECTED_SYSTEM_ROLE_NAMES`).
  2. Facility-custom roles (`is_system = 0`, `facility_id IS NOT NULL`) remain dynamically creatable and facility-scoped.
  3. Preserve the existing global `UNIQUE(roles.name)` constraint (no schema change).
  4. Apply the approved classification using the existing schema (`002_milestone_6_c2b.sql:L400-407`) and verified enforcement rules (`roles.service.js`, `sod_conflict_rules`, Decision #7/#10 guards).
  5. No permissions are granted and no roles are created as part of recording this decision.

**Technical Schema Basis (`002_milestone_6_c2b.sql:L400-407`, `roles.service.js`):**
- **Protected System Role (`is_system = 1`, `facility_id IS NULL`, in `PROTECTED_SYSTEM_ROLE_NAMES`):** Non-deletable, immutable internal `name`, core permissions protected from removal; `display_name` customizable.
- **Editable System Template (`is_system = 1` or `0`, `facility_id IS NULL`, NOT deletion/customization-locked):** Global baseline template; facilities may customize non-prohibited permissions or clone to a facility-custom role (`is_system = 0`, `facility_id = X`), subject to `sod_conflict_rules` and Decision #7/#10 guards (e.g., cannot turn `hr_officer` into `admin`, grant HMIS clinical writes, or auto-grant Blood Bank to `lab`).
- **Facility-Custom Role (`is_system = 0`, `facility_id = X`):** Created dynamically per facility, namespaced under `UNIQUE(roles.name)`.

| # | Proposed Role (`slug`) | Approved Classification | Rationale & Governance Safeguards | Owner Status |
|---|---|---|---|---|
| 1 | `managing_director` | **Protected System Role** | Top-tier approval (`#3`), break-glass escalation (`#6`), & elevation target; deleting/renaming breaks governance workflows. | **`OWNER APPROVED (2026-12-08)`** |
| 2 | `clinical_director` | **Protected System Role** | Clinical approval tier (`M8`, `M13`) & `48h` clinical break-glass reviewer (`#6`). | **`OWNER APPROVED (2026-12-08)`** |
| 3 | `director_of_finance` | **Protected System Role** | Budget check, tier-2/3 finance approvals (`#3`), & `48h` billing break-glass reviewer (`#6`). | **`OWNER APPROVED (2026-12-08)`** |
| 4 | `auditor` | **Protected System Role** | Strictly read-only compliance role (`M21 p. 130`); protects zero-write SoD invariant. | **`OWNER APPROVED (2026-12-08)`** |
| 5 | `patient` | **Protected System Role** | Core portal identity (`patient_portal_accounts`, `#8`); own-record isolation invariant. | **`OWNER APPROVED (2026-12-08)`** |
| 6 | `guardian` | **Protected System Role** | Core proxy portal identity (`patient_guardians`, `#8`); `scope_mask` isolation invariant. | **`OWNER APPROVED (2026-12-08)`** |
| 7 | `board_member` | **Editable System Template** | Aggregate governance oversight (`M21 p. 128`); facilities/groups may tailor non-PII dashboard scope. | **`OWNER APPROVED (2026-12-08)`** |
| 8 | `department_head` | **Editable System Template** | Dept supervision (`M21 p. 128`); hospitals may tune dept-level approval/leave scope. | **`OWNER APPROVED (2026-12-08)`** |
| 9 | `ward_staff` | **Editable System Template** | Non-clinical bed allocation (`M1 p. 26`); hospitals may customize ward ops without clinical order rights. | **`OWNER APPROVED (2026-12-08)`** |
| 10 | `blood_bank_staff` | **Editable System Template** | Dedicated restricted secondary template (`#2`); general `lab` never auto-inherits Blood Bank privileges. | **`OWNER APPROVED (2026-12-08)`** |
| 11 | `accountant` | **Editable System Template** | Separate finance/reconciliation template (`#1`, `#6`); SoD blocks POS collection & self-approval. | **`OWNER APPROVED (2026-12-08)`** |
| 12 | `hr_officer` | **Editable System Template** | Operational HR & payroll prep (`M21 p. 133`); customizable within HR scope (blocked from `admin`/payroll approval). | **`OWNER APPROVED (2026-12-08)`** |
| 13 | `hr_manager` | **Editable System Template** | Supervisory HR & payroll review (`M10 p. 66`); customizable within HR SoD boundaries. | **`OWNER APPROVED (2026-12-08)`** |
| 14 | `inventory_manager` | **Editable System Template** | Store supervision & reconciliations (`M13 p. 77`); customizable per facility store structure. | **`OWNER APPROVED (2026-12-08)`** |
| 15 | `main_storekeeper` | **Editable System Template** | Standalone main-store template (`#2`); scoped to `store_type='main'`, zero clinical-record access. | **`OWNER APPROVED (2026-12-08)`** |
| 16 | `clinical_storekeeper` | **Editable System Template** | Standalone clinical-store template (`#2`); scoped to `store_type='clinical'`, zero clinical privileges. | **`OWNER APPROVED (2026-12-08)`** |
| 17 | `procurement_officer` | **Editable System Template** | Sourcing/RFQs/draft POs (`M12`); customizable per procurement team size (PO approval remains SoD-blocked). | **`OWNER APPROVED (2026-12-08)`** |
| 18 | `asset_officer` | **Editable System Template** | Asset registry & disposal requests (`M14`); customizable per facility asset staffing. | **`OWNER APPROVED (2026-12-08)`** |
| 19 | `biomedical_engineer` | **Editable System Template** | Medical equipment maintenance (`M14 p. 82`); customizable per facility equipment scope. | **`OWNER APPROVED (2026-12-08)`** |
| 20 | `maintenance_supervisor` | **Editable System Template** | Work-order scheduling/closure (`M14 p. 82`); customizable per facility maintenance team. | **`OWNER APPROVED (2026-12-08)`** |
| 21 | `it_officer` | **Editable System Template** | IT assets & integration alerts (`M14 p. 82`, `M22 p. 138`); customizable (blocked from `roles.manage`). | **`OWNER APPROVED (2026-12-08)`** |
| 22 | `records_officer` | **Editable System Template** | Document archiving/classification (`M15`); customizable by confidentiality clearance. | **`OWNER APPROVED (2026-12-08)`** |
| 23 | `insurance_officer` | **Editable System Template** | Payer claims/pre-auths (`M21 p. 129`); customizable per facility billing/insurance desk. | **`OWNER APPROVED (2026-12-08)`** |
| 24 | `customer_care_officer` | **Editable System Template** | Feedback/complaint handling (`M19 p. 112`); customizable (anonymous submitter masking preserved). | **`OWNER APPROVED (2026-12-08)`** |
| 25 | `hmis_officer` | **Editable System Template** | Standalone HMIS reporting template (`#2`); zero clinical-record modification. | **`OWNER APPROVED (2026-12-08)`** |

---

## 3. Decision `OD-2` — HMIS Report Approval Authority (`M23 Sec 23.6, p. 158`)

- **Owner Decision Status:** **`PENDING — OWNER DECISION REQUIRED`**
- **Guidebook Evidence:** `M23.4 p. 156` (*"HMIS officers may prepare and validate authorized HMIS reports"*) and `M23.6 p. 158` (*"allow authorized users to review and approve reports before exporting or submitting them"*). The Guidebook does **not** name a single approver role.
- **Alternatives:**
  - **Alternative 1 — `managing_director`:** Highest institutional accountability before MINISANTE submission; clean SoD from `hmis_officer` and clinical/records teams; slight risk of executive bottleneck if monthly/weekly batches are frequent.
  - **Alternative 2 — `clinical_director`:** Strong clinical/diagnostic indicator verification (`diagnoses.icd11_code`, `hmis_group`); leaves non-clinical/financial/bed HMIS metrics without executive finance/ops sign-off.
  - **Alternative 3 — Designated `HMIS / Records Supervisor` (e.g., `records_officer` supervisor or `department_head` of Medical Records):** Fast operational turnaround; weaker executive sign-off unless co-approved for statutory external submission.
- **Recommendation *(Proposed — Not Approved)*:** Designate **`managing_director`** (with optional pre-review by `clinical_director` for clinical indicators), enforcing `preparer (hmis_officer) <> approver` SoD.

---

## 4. Decision `OD-3` — Official `Facility #1` Identity (`Decision #5` Gate)

- **Owner Decision Status:** **`PENDING — OWNER DECISION REQUIRED`**
- **Provisional Name:** `St. Michel` *(recorded as provisional only in Decision #5)*.
- **Required Input:** Official legal/operational **Facility Name** and **Facility Code** (e.g., short uppercase code for `facilities.code`) to seed `Facility #1` in Milestone 6C Phase 3. *(Do not invent either value.)*

---

## 5. Decision `OD-4` — Temporary Technical Privilege Elevation Approver (`Decision #7` Gate)

- **Owner Decision Status:** **`PENDING — OWNER DECISION REQUIRED`**
- **Requirement:** Under Decision #7 Clarification #4, any temporary technical privilege elevation requires an independent authorized approver, documented reason, defined expiry, and immutable audit logging. **The requesting administrator can never approve their own elevation.**
- **Alternatives:**
  - **Alternative 1 — `managing_director`** *(Recommended)*: Preserves strict separation between technical IT and executive governance.
  - **Alternative 2 — Designated Independent Governance / Compliance Officer** (e.g., `board_member` or dedicated governance approver).
  - **Alternative 3 — Second Independent `admin`** *(only for non-clinical technical elevation, never for clinical/financial access)*.

---

## 6. Decision `OD-5` — Workflow Participant Accounts (`MILESTONE_6A_REVIEW_SUMMARY.md Sec 1.3`)

- **Owner Decision Status:** **`PENDING — OWNER DECISION REQUIRED`**
- **Distinction:** **Workflow Participant** (named/referenced in a record without login) vs. **Notification Recipient** (receives alerts without interactive chart login) vs. **Full Login Account** (row in `users` + `user_roles`).

| Participant Group | Guidebook Source | Options & Recommendation *(Proposed — Not Approved)* |
|---|---|---|
| **1. Porters** | `M4 p. 40` | **Workflow participant** (logged by `ward_staff`/`nurse` on transfer/transport) vs. minimal login account. *Rec:* Workflow participant unless mobile task-tracking is scoped in `6D`. |
| **2. Ambulance Staff / Drivers** | `M4 p. 40` | **Workflow participant** (driver/ambulance metadata recorded on `transfers`) vs. minimal transfer-dispatch login account. *Rec:* Workflow participant until `6D` ambulance dispatch is scoped. |
| **3. Hospital Security Personnel** | `M17 p. 92`, `M20 p. 114` | **Notification recipient** (ICSR unauthorized-entry alerts) vs. minimal security-console login account. *Rec:* Notification recipient / minimal alert-ack role scoped in `6F` (zero clinical/billing access). |

---

## 7. External Confirmations (`OD-6` Legal & `OD-7` Finance — External Dependencies)

| ID | External Authority | Required Confirmation | Status |
|---|---|---|---|
| **`OD-6A`** | **Rwandan Legal Counsel** (`#8`) | Statutory majority age, medical/digital consent age, emancipated-minor exceptions, and acceptable court/POA guardian documentation. *(No auto-expiry implemented until confirmed.)* | **`EXTERNAL LEGAL DEPENDENCY — PENDING`** |
| **`OD-6B`** | **Rwandan Legal Counsel** (`#9`) | Statutory audit-log retention period (years online + archival requirements). *(No retention period invented.)* | **`EXTERNAL LEGAL DEPENDENCY — PENDING`** |
| **`OD-7`** | **Finance Management** (`#3`) | Actual RWF monetary approval thresholds and facility delegated limits per transaction type. *(Until configured, role-based multi-step routing applies; `NULL` bounds never bypass approvals.)* | **`EXTERNAL FINANCE DEPENDENCY — PENDING`** |

---

## 8. Technical Readiness Blockers (Implementation Tasks — Not Owner Policy Decisions)

Per Stage 2B audit, the following **implementation tasks** must execute in Milestone 6C (only after owner decisions & separate 6C authorization):
1. **Scoped `user_roles` Migration (Phase 4 Step 2a–2c):** Expand `(user_id, role_id)` to support `scope_type`, `facility_id`, `department_id`, `store_id`, `is_active`, `valid_from`, `valid_until`, `scope_fingerprint`, and `chk_ur_scope`.
2. **Auth & Persistent Session Revocation:** Update `auth.service.js` (`loadAuthenticatedUser`) to load active scoped `user_roles`, `user_permission_denies`, `users.token_version`, and `revoked_tokens`.
3. **Mandatory Soft-Revocation Refactor (`users.service.js:L845, 1070`):** Replace `DELETE FROM user_roles` with soft-revocation `UPDATE` *before* Phase 5 removes `DELETE` on `user_roles`.
4. **`roles.service.js` Enforcement:** Implement `is_system` + `PROTECTED_SYSTEM_ROLE_NAMES` + `facility_id` classification logic, `UNIQUE(roles.name)` facility namespacing, template cloning, and `sod_conflict_rules` checks.
5. **Dashboard & Legacy Permission Migration:** Move `GET /api/admin/dashboard/overview` (`/admin/overview`) off `requireAdmin` (**#7**), migrate analytics endpoints off `*.manage` (`dashboard.routes.js`, `AppRoutes.jsx`, `navigation.js`), and provision/verify operational roles before stripping the `4` legacy permissions from `admin`.
6. **ER Assignment & Break-Glass Validation:** Enforce active ER `user_roles.department_id` check for `emergency_billing` by `receptionist`/`cashier`, mandatory responsible clinician ID, `4h` clinical TTL vs. `24h` billing follow-up separation, and `48h` non-self review.
7. **Audit Integrity & `session_jti`:** Capture `session_jti` in audit events before enabling `60s` view-only dedup, add `prev_hash`/`entry_hash` in Phase 4 `audit_logs` DDL, and design external integrity anchoring.
8. **MariaDB `10.4.28` Compatibility & Phase 5:** Test `medlink_janitor` (`v_expired_revoked_tokens` under `ACCOUNT LOCK`ed `medlink_migrator` vs. fallback), Phase 0 orphan-FK preflight, and `1142` negative grant tests on `medlink_test`.

---

## 9. Authorization Boundary

> [!CAUTION]
> **Explicit Boundary:** This Consolidated Owner Decision Package **does NOT authorize Milestone 6C implementation**.
> - Production `medlink` remains untouched (`32` tables, `40` foreign keys).
> - `medlink_test` remains at audited C2B state (`48` tables, `106` foreign keys).
> - Milestone 6C execution requires: (1) owner decisions on `OD-1` through `OD-5`, (2) required external confirmations (`OD-6A`, `OD-6B`, `OD-7`) for dependent modules, and (3) **separate explicit written authorization** from the project owner to begin Milestone 6C.
