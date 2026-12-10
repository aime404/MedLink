# MEDLINK — Milestone 6C Stakeholder Decision Register

**Document Purpose:** Evidence-based, management-ready decision register for the ten (`10`) pending stakeholder `OPEN DECISION` items identified during Milestone 6B.
**Stage:** Stage 6A — Stakeholder Decision Register Preparation (Documentation Only)
**Authoritative Workflow Source:** `MEDLINK GUIDEBOOK-1.pdf` (`pp. 1–173`)
**Baseline & Architecture Sources:**
- `docs/MILESTONE_6B_ARCHITECTURE_PROPOSAL.md`
- `docs/MILESTONE_6B_CLOSURE_AND_6C_READINESS.md`
- `docs/CANONICAL_DATABASE_BASELINE.md`
- `docs/MILESTONE_6A_REVIEW_SUMMARY.md`
- Verified application & RBAC code (`backend/src/services/roles.service.js`, `backend/src/middleware/auth.middleware.js`, `frontend/src/routes/AppRoutes.jsx`, `frontend/src/app/navigation.js`, `frontend/src/utils/permissions.js`)

> [!IMPORTANT]
> **Governance Notice:** This document tracks formal owner decisions for Milestone 6C readiness and does **not** authorize Milestone 6C implementation. All ten (`10/10`) stakeholder policy decisions (#1–#10) are **`APPROVED`** (`2026-12-08`: #1 Option A, #2 Option C, #3 Option C, #4 Option B, #5 Option A, #6 Option A, #7 Option A, #8 Option A, #9 Option A Strengthened, #10 Option A). Outstanding legal confirmations (statutory majority/consent age, emancipated-minor rules, guardian docs, audit retention period) and unresolved business-role classifications (`#10`) remain explicit **implementation gates**, and Milestone 6C execution still requires separate authorization.

---

## Executive Summary

Milestone 6B C2B schema expansion is complete and independently audited on `medlink_test` (`48` tables, `106` foreign keys, `191` indexes, `16` `CHECK` constraints; `database/migrations/002_milestone_6_c2b.sql` SHA-256 `568b15d1965c1c2d7f48425e22bf59c83040a375be05bb0e5dd937e5a3b40bea`). Production `medlink` remains untouched (`32` tables, `40` foreign keys).

Before Milestone 6C (data backfill, RBAC/SoD enforcement, approval workflows, facility scoping, patient/guardian portal controls, and audit enhancements) can begin, **10 policy, organizational, and regulatory decisions** require explicit project-owner approval. The MEDLINK Guidebook (`pp. 1–173`) defines intended hospital workflows and high-level security principles, but leaves specific operational policies, RWF monetary thresholds, statutory cutoffs, and role consolidations to facility/owner governance.

### Quick-Reference Index

| # | Decision Topic | Primary Blocked 6C Work | Current Status |
| :--- | :--- | :--- | :--- |
| **1** | Cashier vs. Receptionist vs. Accountant Responsibilities | Role permission seeding, billing/payment SoD rules | `APPROVED (OPTION A — 2026-12-08)` |
| **2** | Main/Clinical Storekeeper, Blood Bank & HMIS Role Structure | Inventory/store-scoped roles, blood bank & HMIS role seeding | `APPROVED (OPTION C — 2026-12-08)` |
| **3** | Monetary Approval Thresholds (RWF) & Workflow Routing | `approval_workflows` & `approval_workflow_steps` seeding | `APPROVED (OPTION C — 2026-12-08)` |
| **4** | Multi-Facility Patient Sharing vs. Facility Siloing | Cross-facility patient lookup, `cross_facility_chart` enforcement | `APPROVED (OPTION B — 2026-12-08)` |
| **5** | Single-Facility vs. Multi-Facility Launch & `admin` Default Scope | Phase 3 `Facility #1` backfill & Phase 4 `user_roles.scope_type` | `APPROVED (OPTION A — 2026-12-08)` |
| **6** | Emergency Override Eligibility, Expiry (TTL) & Independent Review | `break_glass_overrides` policy, TTL, & review queue | `APPROVED (OPTION A — 2026-12-08)` |
| **7** | De-Privileging the Technical `admin` Account | Removing 4 operational permissions from `admin` & operational `requireAdmin` routes | `APPROVED (OPTION A — 2026-12-08)` |
| **8** | Patient/Guardian Portal KYC Channel & Legal Majority Age | `patient_portal_accounts` verification & `patient_guardians` minor rules *(legal gate)* | `APPROVED (OPTION A — 2026-12-08)` |
| **9** | Sensitive-Read Audit Scope, Retention, Deduplication & Hash-Chaining | `audit_logs` read-logging, hash-chaining & `session_jti` *(retention legal gate)* | `APPROVED (OPTION A, STRENGTHENED — 2026-12-08)` |
| **10** | Protected System Roles vs. Facility-Customizable Roles | `roles.service.js` protection rules & custom-role scoping *(classification gate)* | `APPROVED (OPTION A — 2026-12-08)` |

---

## Decision 1: Cashier vs. Receptionist vs. Accountant Responsibilities

### 1. Exact Decision Requiring Owner Approval
Define the exact boundary between **`receptionist`**, **`cashier`**, and **`accountant` / finance** roles regarding patient registration, payment collection, receipt printing, invoice adjustments, and financial reconciliation.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M1 Sec 3.16, p. 25` (`Receptionist`):** *"Register patients, open visits, manage queues, view authorized patient details, record payments and print receipts."*
- **Guidebook — `M1 Sec 3.16, p. 26` (`Finance staff`):** *"Verify charges, manage payer balances, reconcile payments, process authorized adjustments and prepare financial reports."*
- **Guidebook — `M21 Sec 21.2, p. 129` (`Receptionist`):** *"Register patients, manage appointments, open visits, update authorized demographic details, and manage reception queues."* (Note: `M21 Sec 21.2` omits payment collection from `Receptionist`.)
- **Guidebook — `M21 Sec 21.2, p. 129` (`Accountant / Finance Officer`):** *"Manage authorized invoices, receipts, payments, expenses, accounts, reconciliations, and financial reports."*
- **Current Codebase & Canonical DB:** `backend/src/services/roles.service.js` (`L6–15`, `PROTECTED_SYSTEM_ROLE_NAMES`) includes `cashier` alongside `receptionist` as one of the `8` protected system roles (`admin`, `receptionist`, `nurse`, `doctor`, `lab`, `imaging`, `pharmacist`, `cashier`). `cashier` does not appear as a separate row in `M21 Sec 21.2`. Currently, `frontend/src/routes/AppRoutes.jsx` uses coarse legacy permission `billing.manage`.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `roles`, `role_permissions`, `user_roles`, `sod_conflict_rules`, `payments`, `invoices`.
- **Permissions / APIs:** Billing, payment recording, receipt issuance, refund/adjustment, and reconciliation endpoints.
- **Frontend:** Reception desk workflows, cashier/billing desk views, and finance/accounting views (`AppRoutes.jsx`, `navigation.js`).

### 4. Available Choices
- **Choice A (Documented Dual-Model — Separate `cashier` + `accountant`, Receptionist Registration-Only):** Align with `M21 Sec 21.2 p. 129` for `receptionist` (registration/visits/queues only, no payment recording), retain existing DB role `cashier` for point-of-service payment collection and receipt printing, and add/use `accountant` for reconciliations, payer balances, expenses, and adjustments (`M1 Sec 3.16 p. 26`, `M21 Sec 21.2 p. 129`).
- **Choice B (Documented `M1 Sec 3.16` Model — Receptionist Collects Payments, No Separate `cashier` in Workflow):** Allow `receptionist` to record payments and print receipts per `M1 Sec 3.16 p. 25`, and keep `cashier` as an alias/specialized desk role or phase it out for facilities with combined front-desk billing, while `accountant` handles reconciliation and adjustments.
- **Choice C (Proposed Hybrid — Configurable Per-Facility Mode):** Keep `cashier`, `receptionist`, and `accountant` distinct in the permission catalog, but allow facility admins to grant payment-collection permissions to `receptionist` only in small clinics where front-desk and cashier are combined, subject to Segregation of Duties (SoD) blocking the same user from both collecting payments and approving reconciliations/adjustments.

### 5. Operational & Security Implications
- **Choice A:** Strongest Separation of Duties (SoD) between front-desk patient intake and cash handling; prevents queue-manipulation + cash-skimming risks. Requires dedicated cashier staffing at every shift.
- **Choice B:** Fits smaller facilities with combined reception/cashier desks, but weakens cash-handling SoD if the same staff member opens visits, applies discounts/exemptions, and collects cash.
- **Choice C:** Supports both hospital and clinic staffing models without schema rework, provided `sod_conflict_rules` prevents a single user from both recording payments and reconciling/adjusting invoices.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Whether hospital cash-handling policy prohibits receptionists from touching cash/mobile-money receipts, and whether `cashier` vs. `accountant` must be strictly separated for external financial audit compliance.

### 7. Blocked Milestone 6C Tasks
- Permission catalog seeding for `receptionist`, `cashier`, and `accountant`.
- `sod_conflict_rules` seeding for billing/payment/adjustment conflicts.
- Replacing legacy `billing.manage` checks in routes and UI.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice A** as the default baseline (matching `M21 Sec 21.2 p. 129` and keeping `cashier` for point-of-service collection while separating `accountant` for reconciliation/adjustments), with strict SoD preventing payment collectors from approving invoice adjustments or reconciliations.

### 9. Exact Question for the Project Owner
> *"Should `receptionist` be restricted to registration, visits, and queues (with `cashier` handling point-of-service payments/receipts and `accountant` handling reconciliations/adjustments), or should `receptionist` also be permitted to record payments and print receipts?"*

### 10. Sign-Off Record
- **Decision #1:** **`APPROVED`**
- **Selected Option:** **`OPTION A`**
- **Owner's Decision:** `Approved Option A.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Security Safeguards:**
  1. Receptionists handle patient registration, appointments, visits, and queues by default.
  2. Authorized receptionists may receive an additional Cashier role through an explicit, auditable role assignment.
  3. Cashiers collect authorized payments and issue receipts.
  4. Accountants remain separate and handle reconciliation, financial records, and authorized adjustments.
  5. Payment collectors must not reconcile or approve their own transactions.
  6. Payment collection, adjustments, and reconciliation must have appropriate permission-level and transaction-level audit controls.

---

## Decision 2: Main/Clinical Storekeeper, Blood Bank & HMIS Role Structure

### 1. Exact Decision Requiring Owner Approval
Decide whether **`Main Storekeeper`**, **`Clinical Storekeeper`**, **`Blood Bank Staff`**, and **`HMIS Officer`** should be seeded as dedicated system roles or modeled via generic roles (`Inventory / Storekeeper`, `Laboratory Technician`, `Records / Archive Officer`) combined with store/department scoping or sub-permissions.

### 2. Current Documented Behavior & Guidebook Evidence
- **Inventory / Storekeepers — `M13 Sec 13.20, p. 77`:** Explicitly distinguishes **`Main Storekeeper`** (*"Receive, store, issue, and transfer main inventory items"*) and **`Clinical Storekeeper`** (*"Manage medical supplies in clinical stores"*), alongside `Inventory Manager` (*"Supervise inventory, stock controls, and reconciliation"*). By contrast, `M21 Sec 21.2 p. 129` lists a single generic `Inventory / Storekeeper` role.
- **Blood Bank — `M3 Sec 3.6–3.10, pp. 36–38` & `M21 Sec 21.4, p. 131`:** *"Authorized blood-bank staff manage inventory, testing, compatibility, and issue records"* (`M21 p. 131`); `M3.10 p. 38` states *"Require authorized approval and documentation for disposal or write-off."* `M21 Sec 21.2` does not list `blood_bank_staff` separately from `Laboratory Technician`.
- **HMIS — `M23 Sec 23.4 & 23.6, pp. 156, 158`:** *"HMIS officers may prepare and validate authorized HMIS reports"* (`M23.4 p. 156`); *"validate missing data, duplicate records... allow authorized users to review and approve reports before exporting or submitting them"* (`M23.6 p. 158`). `M21 Sec 21.2` does not list `hmis_officer` separately from `Records / Archive Officer`.
- **Current DB Schema (`002_milestone_6_c2b.sql`):** `stores` already has `store_type ENUM('main','clinical','pharmacy','lab_reagent')`, and `user_roles` supports `store_id` scoping.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `roles`, `role_permissions`, `user_roles` (`store_id`, `department_id`), `stores`, `sod_conflict_rules`.
- **Permissions / APIs:** Inventory receipt/issue/transfer/disposal, blood bank inventory/cross-match/issue/write-off, HMIS report preparation/approval/export.
- **Frontend:** Role management UI, inventory store selectors, blood bank module guards, HMIS reporting dashboard.

### 4. Available Choices
- **Choice A (Dedicated Granular Roles — `M13` / `M3` / `M23` Alignment):** Seed distinct roles for `main_storekeeper`, `clinical_storekeeper`, `inventory_manager`, `blood_bank_staff`, and `hmis_officer` with least-privilege permissions per domain.
- **Choice B (Generic `M21 Sec 21.2` Roles + `store_id` / `department_id` Scoping):** Keep generic `storekeeper` (differentiating Main vs. Clinical access via `user_roles.store_id` -> `stores.store_type`), keep Blood Bank under `lab` + specific blood-bank permissions, and keep HMIS under `records_officer` + HMIS permissions.
- **Choice C (Proposed Hybrid — Dedicated Roles for `main_storekeeper` / `clinical_storekeeper` / `hmis_officer`, Scoped Sub-Role or Permission for Blood Bank):** Separate storekeepers and HMIS officers explicitly (reflecting distinct workflows in `M13` and `M23`), while allowing hospitals to assign blood-bank permissions either to a dedicated `blood_bank_staff` role or to designated `lab` staff.

### 5. Operational & Security Implications
- **Choice A:** Clearer auditability and out-of-the-box least privilege (e.g., clinical storekeepers cannot issue from main store; general lab techs cannot issue blood units; records clerks cannot export HMIS reports without approval). Increases total number of baseline roles to administer.
- **Choice B:** Fewer roles to manage, but requires disciplined `store_id` and granular permission assignment by facility admins to avoid over-privileged `lab` or `records` users.
- **Choice C:** Balances operational clarity in procurement/supply-chain and statutory HMIS reporting with flexible staffing in smaller labs.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Whether Rwandan Ministry of Health / hospital accreditation requires dedicated, separately credentialed Blood Bank and HMIS Officer roles, and whether Main Store and Clinical Store staff are always separate personnel.

### 7. Blocked Milestone 6C Tasks
- Baseline role seeding (`roles` & `role_permissions`).
- Store-scoped RBAC middleware design (`user_roles.store_id`).
- `sod_conflict_rules` for inventory requisition vs. issue vs. disposal approval.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice A** (or **Choice C** if smaller facilities share lab/blood-bank personnel), leveraging `stores.store_type` and `user_roles.store_id` so Main vs. Clinical store isolation is enforced at both the role and store-assignment levels.

### 9. Exact Question for the Project Owner
> *"Should `Main Storekeeper`, `Clinical Storekeeper`, `Blood Bank Staff`, and `HMIS Officer` be seeded as separate standard roles, or consolidated under generic `Storekeeper`, `Laboratory Technician`, and `Records / Archive Officer` roles using store/department scoping and granular permissions?"*

### 10. Sign-Off Record
- **Decision #2:** **`APPROVED`**
- **Selected Option:** **`OPTION C — Hybrid Structure`**
- **Owner's Decision:** `Approved Option C.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy:**
  1. **Main Storekeeper:** A standalone role, scoped to the assigned facility and main store. It must not automatically grant clinical-record access.
  2. **Clinical Storekeeper:** A standalone role, scoped to the assigned facility and authorized clinical store/department. It must not grant prescribing, diagnosis, or other clinical privileges.
  3. **Blood Bank Staff:** A dedicated, restricted role that may be assigned as an explicit secondary role to authorized laboratory personnel. General Laboratory Technician access must not automatically grant blood-bank privileges.
  4. **HMIS Officer:** A standalone role for authorized HMIS reporting, data-quality validation, and report preparation. It must not grant permission to modify clinical records.
- **Mandatory Safeguards:**
  - Apply explicit facility, department, and store-level scope restrictions.
  - Require auditable assignment of secondary roles.
  - Enforce separation of duties for inventory transfers, approvals, blood-unit disposal, and report approval.
  - Require appropriate audit trails for sensitive blood-bank and HMIS activities.
  - Do not infer or grant permissions beyond those explicitly approved.

---

## Decision 3: Monetary Approval Thresholds (RWF) & Workflow Routing

### 1. Exact Decision Requiring Owner Approval
Define the **RWF monetary thresholds** and **multi-step approval chains** for purchase requisitions/POs, expenses, refunds/invoice write-offs, inventory disposals, and payroll authorization.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M21 Sec 21.5, p. 133`:** *"Approval thresholds must be configurable by transaction type, facility policy, applicable regulations, and delegated financial authority. The system must not assume every hospital uses the same approval hierarchy."*
- **Guidebook — `M8, pp. 49–50` (`Requisitions & Purchase Orders`):** Describes multi-tier routing (`HOD` -> `Clinical Director` -> `Managing Director` for POs, with `Director of Finance` budget check).
- **Guidebook — `M11, p. 69` (`Expenses`):** Requires authorized expense verification and approval.
- **Guidebook — `M10, pp. 66–67` & `M21, p. 133` (`Payroll 3-Way SoD`):** `HR` prepares payroll -> independent reviewer verifies -> designated financial/executive approver authorizes.
- **Guidebook — `M14, p. 81` (`Asset/Inventory Disposal`):** Requires management and committee approval.
- **Important Gap:** The Guidebook contains **no fixed RWF amounts** (only illustrative workflow examples).
- **Current DB Schema (`002_milestone_6_c2b.sql`):** `approval_workflows` has `min_amount DECIMAL(18,2) NULL DEFAULT NULL`, `max_amount DECIMAL(18,2) NULL DEFAULT NULL`, `currency='RWF'`, alongside `approval_workflow_steps` and `approval_groups`.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `approval_workflows`, `approval_workflow_steps`, `approval_groups`, `approval_group_members`, `approval_requests`.
- **APIs / Backend:** Workflow engine routing logic, threshold evaluation, budget check integration, 3-way payroll SoD enforcement.
- **Frontend:** Admin workflow configuration UI, approval inbox/queues for HOD, Finance, Clinical Director, and Managing Director.

### 4. Available Choices
- **Choice A (Owner-Defined Baseline RWF Tiers Seeded Per Transaction Type):** Project owner specifies exact RWF brackets (e.g., Tier 1 HOD/Finance, Tier 2 Clinical Director/DOF, Tier 3 MD/Board) to seed default workflows for POs, expenses, refunds/write-offs, and disposals, editable later per facility.
- **Choice B (Zero-Threshold / Role-Only Routing at Launch, Configurable Per Facility):** Seed workflows with `min_amount = NULL` / `max_amount = NULL` (routing purely by transaction type and mandatory 2-step/3-step sign-off) until each hospital configures its own RWF limits in the UI.
- **Choice C (Proposed Hybrid — Mandatory Multi-Step Chains + Owner-Supplied Initial RWF Brackets for Facility #1):** Enforce non-bypassable structural rules immediately (e.g., 3-way payroll SoD, committee/management sign-off for disposals) and seed concrete RWF tiers only for transactions where the owner supplies approved figures.

### 5. Operational & Security Implications
- **Choice A:** Immediate financial control from day one, but hardcoded guesses without owner sign-off risk blocking routine hospital purchases or bypassing executive oversight.
- **Choice B:** Prevents arbitrary thresholds from blocking operations, but leaves high-value transactions without automated monetary escalation until an admin configures thresholds.
- **Choice C:** Respects `M21 Sec 21.5 p. 133` by keeping monetary thresholds policy-driven while guaranteeing structural SoD (e.g., payroll 3-way split) cannot be bypassed.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Exact RWF delegation-of-authority limits approved by the hospital board/finance policy for POs, expenses, patient bill write-offs/refunds, and asset disposals.

### 7. Blocked Milestone 6C Tasks
- Default seeding of `approval_workflows` and `approval_workflow_steps`.
- Automated amount-based escalation tests in the approval engine.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice C**: enforce structural multi-step SoD (including 3-way payroll) in code/seed data, and seed exact RWF tiers **only** from owner-provided delegation-of-authority figures (or leave `min_amount`/`max_amount` `NULL` for facility configuration if figures are not yet finalized).

### 9. Exact Question for the Project Owner
> *"What exact RWF monetary thresholds and approver hierarchies should be seeded for purchase requisitions/POs, expenses, refunds/write-offs, and disposals—or should initial workflows launch with `NULL` monetary thresholds to be configured per facility after deployment?"*

### 10. Sign-Off Record
- **Decision #3:** **`APPROVED`**
- **Selected Option:** **`Option C — Hybrid Thresholds`**
- **Owner's Decision:** `Approved the hybrid financial approval model without fixed RWF thresholds.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy:**
  1. **Organization-Wide and Facility-Level Controls:**
     - Establish organization-wide mandatory financial controls and maximum approval ceilings.
     - Allow facility-specific delegated approval limits within those organization-wide ceilings.
     - Escalate exceptional transactions to the appropriate executive or committee.
     - Monetary limits must be configurable through approval workflows, not hard-coded.
  2. **Initial Configuration Without Invented Monetary Limits:**
     - Do not seed arbitrary RWF thresholds.
     - Until Finance Management approves actual amounts, use role-based, multi-step approval routing.
     - `NULL` monetary bounds must never mean unrestricted approval or bypass mandatory approval steps.
     - Actual facility limits require authorized configuration and approval.
  3. **Anti-Splitting Protection:**
     - Use a `7`-day aggregation window to identify potentially related transactions split to evade approval limits.
     - Evaluate relevant attributes, including vendor, facility, department, initiator, and transaction purpose.
     - Flag suspicious combinations and escalate them for review.
     - Do not automatically classify a flagged transaction as misconduct.
  4. **Same-Day Voids Versus Post-Settlement Refunds:**
     - Same-day voids before settlement require independent verification.
     - The original cashier must not approve their own void.
     - Post-settlement refunds require two-step approval.
     - The original collector must be excluded from approval.
  5. **Mandatory Safeguards:**
     - No self-approval.
     - Separation of transaction initiation, review, and approval.
     - Auditable approval history and immutable records.
     - Conflict-of-interest declaration and recusal.
     - Facility-level authorization and scope enforcement.
     - Emergency clinical care must not be blocked by financial approval requirements; emergency exceptions require appropriate logging and independent follow-up review.

---

## Decision 4: Multi-Facility Patient Sharing vs. Facility Siloing

### 1. Exact Decision Requiring Owner Approval
Decide whether patient master demographics and clinical records are **strictly siloed per facility** (requiring explicit cross-facility authorization or emergency override) or **shared across facilities** within the same hospital group.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M21 Sec 21.6, p. 133`:** *"Separate access to each facility and department. Consolidated reporting for users authorized to oversee multiple facilities. ... For example, a pharmacy manager at Hospital A should not automatically access identifiable pharmacy or patient records at Hospital B unless that access has been explicitly granted."*
- **Guidebook — `M1 Sec 3.2C, p. 7` & `M4, p. 40`:** Covers external referrals and patient transfers, where clinical summaries/records move intentionally through referral/transfer workflows rather than automatic global browsing.
- **Current DB Schema (`002_milestone_6_c2b.sql`):** `break_glass_overrides` includes `override_type` `'cross_facility_chart'`; `patients` will receive `registered_facility_id` in Phase 3.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `patients` (`registered_facility_id`), `visits`, `consultations`, `patient_documents`, `transfers`, `break_glass_overrides` (`cross_facility_chart`).
- **APIs / Backend:** Patient search queries, chart/EMR read guards, referral/transfer record-sharing endpoints.
- **Frontend:** Patient search bar, cross-facility warning/break-glass prompt, referral/transfer summary views.

### 4. Available Choices
- **Choice A (Strict Facility Siloing — Documented `M21 Sec 21.6` Default):** Users only search and view patients registered/seen at their assigned facility (`user_roles.facility_id`). Access to another facility's chart requires either an explicit multi-facility role assignment, an active referral/transfer, or a logged `cross_facility_chart` break-glass override.
- **Choice B (Shared Group Master Patient Index [MPI], Siloed Clinical Charts):** Allow receptionists/clinicians across a group to search minimal demographic identity (Name/UPID/NIDA) to avoid duplicate patient records, while keeping clinical encounters, labs, and prescriptions siloed per facility unless transferred or overridden.
- **Choice C (Group-Wide Shared Clinical Records):** All clinicians in a multi-facility organization can view any patient's full clinical history across facilities without explicit transfer or break-glass. *(Conflicts with `M21 Sec 21.6 p. 133` example.)*

### 5. Operational & Security Implications
- **Choice A:** Maximum privacy and strict compliance with `M21 Sec 21.6 p. 133`, but may create duplicate patient registrations if a patient visits Hospital A and Hospital B under the same group.
- **Choice B:** Prevents duplicate UPID/patient records across sister facilities while still protecting identifiable clinical records per `M21 Sec 21.6`.
- **Choice C:** Simplifies continuity of care across sister facilities, but violates the Guidebook's explicit Hospital A vs. Hospital B isolation requirement (`p. 133`).

### 6. Uncertainties Requiring Legal or Management Confirmation
- Whether the organization operates as one legal entity sharing a single Master Patient Index (MPI) or legally separate hospitals requiring strict tenant-like patient isolation under Rwandan data protection rules.

### 7. Blocked Milestone 6C Tasks
- Facility-scoping middleware for patient search and EMR endpoints.
- `cross_facility_chart` break-glass trigger conditions and referral record-sharing rules.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice A** for all clinical/financial records (strictly matching `M21 Sec 21.6 p. 133`), and confirm with the owner whether minimal MPI duplicate-checking (**Choice B**) is permitted during registration.

### 9. Exact Question for the Project Owner
> *"Should patient records be strictly siloed per facility (accessible across facilities only via explicit multi-facility grant, referral/transfer, or `cross_facility_chart` break-glass), or should minimal demographic search (MPI) be shared across facilities while clinical records remain siloed?"*

### 10. Sign-Off Record
- **Decision #4:** **`APPROVED`**
- **Selected Option:** **`Option B — Shared Patient Identity (MPI), Isolated Clinical Records`**
- **Owner's Decision:** `Approved Option B with minimal cross-facility patient identity lookup and exclusion of sensitive clinical records from automatic sharing.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy:**
  1. **Shared Patient Identity:**
     - Each patient has one shared MEDLINK identity across participating facilities.
     - Use the existing global patient identity architecture as the intended design basis.
     - When registering a patient at another facility, authorized staff may perform minimal demographic identity lookup to prevent duplicate registrations.
     - Identity lookup must not expose clinical history, financial records, or sensitive documents.
     - Patient identity matching must use reliable identifiers where available and carefully controlled matching where identifiers are unavailable.
     - Incorrect patient merges must be reversible and auditable.
  2. **Facility-Isolated Clinical and Financial Records:**
     - Clinical and financial records remain facility-scoped by default.
     - A facility may access its own authorized patient encounters, consultations, prescriptions, laboratory results, admissions, documents, and billing records.
     - A shared patient identity does not grant unrestricted access to another facility's clinical or financial records.
     - Staff must not receive cross-facility chart access merely because they have a multi-facility role.
  3. **Controlled Cross-Facility Access:**
     Cross-facility clinical access is permitted only through appropriately authorized mechanisms:
     - Active, authorized referrals or transfers, with access limited to the relevant care episode.
     - Explicit, active, and revocable patient or legally authorized guardian consent, limited to the approved scope.
     - Explicit multi-facility authorization where applicable, without bypassing patient-record access controls.
     - Emergency `cross_facility_chart` break-glass access, with documented clinical reason, bounded expiry, and independent post-event review.
  4. **Sensitive Clinical Records:**
     - Records classified as `restricted`, `confidential`, or `sealed` must be excluded from automatic cross-facility sharing.
     - Such records require explicit authorization under applicable policy and access controls.
     - Do not infer permission to access sensitive records from ordinary referral, transfer, or patient identity lookup.
  5. **Accountability and Safeguards:**
     - Consent withdrawal must terminate the associated consent-based access.
     - Every cross-facility lookup and clinical-record access must be auditable.
     - The originating facility remains responsible for corrections to its clinical records.
     - Patient identity merges and corrections must preserve traceable history and support authorized reversal.
     - Emergency care must never be blocked by administrative access barriers; emergency access must be logged and independently reviewed.

---

## Decision 5: Single-Facility vs. Multi-Facility Launch & `admin` Default Scope

### 1. Exact Decision Requiring Owner Approval
Confirm the **initial launch topology** (single facility vs. multi-facility at go-live), the canonical identity of **`Facility #1`**, and whether the existing `admin` user (`admin@stmichel.rw`) should be backfilled with **`org_wide`** or **`facility`** scope in `user_roles`.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M21 Sec 21.6, p. 133`:** Supports multi-facility groups, facility-specific roles, and consolidated oversight for authorized multi-facility users.
- **Guidebook — `M21 Sec 21.2, p. 128` (`System Administrator`):** *"Manage system configuration, user accounts, roles, permissions, and technical settings."*
- **Current DB State (`medlink_test`):** `facilities` has `0` rows; `users` has `1` row (`admin@stmichel.rw`); `user_roles` has `1` row (`(1, 1)`).
- **Planned Milestone 6C Backfill:** Phase 3 seeds `Facility #1` across `17` canonical tables (`departments.uq_dept_fac_name`, etc.), and Phase 4 Step 2b backfills `user_roles.scope_type` (`'org_wide'` vs. `'facility'`).

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `facilities`, `departments` (`uq_dept_fac_name`), `17` canonical facility-scoped tables in Phase 3, `user_roles` (`scope_type`, `facility_id`).
- **APIs / Backend:** Auth/JWT facility context, default facility resolution on login, org-wide vs. single-facility admin guardrails.
- **Frontend:** Facility switcher visibility, onboarding/tenant settings.

### 4. Available Choices
- **Choice A (Single-Facility Launch at Go-Live, Multi-Facility Schema Ready):** Seed `Facility #1` (e.g., St. Michel / primary hospital) as the sole active facility for go-live, hide multi-facility switcher UI until a second facility is added, and backfill `admin@stmichel.rw` with `scope_type = 'org_wide'` (for platform/system administration) or `'facility'` (if single-tenant).
- **Choice B (Multi-Facility Launch at Go-Live):** Seed multiple facilities during Phase 3, require explicit `facility_id` selection at login/session, and assign `admin@stmichel.rw` as `org_wide` super-admin while creating separate facility-level admins.

### 5. Operational & Security Implications
- **Choice A:** Simplest operational rollout with zero login friction for single-hospital staff, while keeping the multi-facility schema ready for future expansion.
- **Choice B:** Enables immediate group-wide deployment, but requires facility-level data separation and multi-facility user provisioning before go-live.
- **Admin Scope Impact:** Giving `admin@stmichel.rw` `org_wide` scope allows managing future facilities; restricting it to `facility` limits blast radius to `Facility #1` only.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Official facility name, code, and metadata for `Facility #1` (St. Michel), and whether additional facilities are onboarded in the initial release.

### 7. Blocked Milestone 6C Tasks
- Phase 3 `Facility #1` seed values and backfill across `17` tables.
- Phase 4 `user_roles` Step 2b backfill (`scope_type = 'org_wide'` vs. `'facility'`).

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice A** (single-facility launch for `Facility #1` with multi-facility schema enabled) and backfill `admin@stmichel.rw` with `scope_type = 'org_wide'` strictly for technical system administration (paired with Decision 7 de-privileging).

### 9. Exact Question for the Project Owner
> *"Are we launching with a single facility (`Facility #1`) or multiple facilities at go-live, what is the official name/code for `Facility #1`, and should `admin@stmichel.rw` be backfilled as `org_wide` or `facility`-scoped?"*

### 10. Sign-Off Record
- **Decision #5:** **`APPROVED`**
- **Selected Option:** **`Option A — Single-Facility Launch (Multi-Facility-Ready Architecture)`**
- **Owner's Decision:** `Approved Option A (provisional first facility: St. Michel; official facility name and code to be confirmed before implementation).`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Safeguards:**
  1. **Launch Model & Facility Identity:**
     - MEDLINK initially launches with one operational facility, provisionally named **St. Michel**, while retaining a multi-facility-ready architecture.
     - The initial user experience should not expose unnecessary multi-facility switching when only one facility is operational, while allowing additional facilities to be onboarded later through an authorized process without redesigning the platform.
     - **Provisional vs. Official Identity:** **St. Michel** is provisional; its official facility name and facility code must be confirmed before implementation. Implementation remains deferred until the official facility name and facility code are confirmed and Milestone 6C is separately authorized.
  2. **Administrator Scope:**
     - Existing technical administrator `admin@stmichel.rw` receives `org_wide` scope strictly for technical system administration.
     - This technical scope does **not** automatically grant access to identifiable patient records, clinical charts, billing transactions, or unrestricted operational functions.
     - Newly created facility administrators default to `facility` scope.
     - Additional organization-wide authority requires explicit authorization, justification, and auditing.
  3. **Facility Isolation & Security Safeguards:**
     - Facility clinical and financial records remain isolated by default (consistent with approved Decision #4).
     - Organization-wide reporting must use separately authorized reporting permissions, and organization-wide technical administration must never bypass patient-record access controls.
     - Administrators cannot grant themselves additional clinical or financial privileges; privilege changes must be independently auditable; facility scope must be enforced in both backend authorization and data access (consistent with Decision #7).

---

## Decision 6: Emergency Override (Break-Glass) Eligibility, Expiry & Independent Review

### 1. Exact Decision Requiring Owner Approval
Define **which roles** may invoke each `break_glass_overrides` type (`emergency_billing`, `cross_dept_chart`, `cross_facility_chart`), the **maximum expiry duration (TTL)**, and **which independent role(s)** must review and close overrides.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `Intro, p. 2` & `M1 Sec 3.10B, p. 17`:** *"Emergency care must not be blocked by an unpaid invoice, missing insurance authorization or incomplete registration when urgent treatment is required. The system should permit authorized emergency overrides, record the reason and responsible clinician, and flag outstanding administrative and financial tasks for follow-up."*
- **Guidebook — `M1, p. 9` & `M1, p. 17`:** Gives clinical emergency examples (chest pain triage; unconscious ER patient).
- **Important Gap:** The Guidebook specifies **no fixed TTL** (e.g., 4 hours vs. 24 hours) and **does not name a single reviewer role**.
- **Current DB Schema (`002_milestone_6_c2b.sql`):** `break_glass_overrides` enforces `override_type ENUM('emergency_billing','cross_dept_chart','cross_facility_chart')`, `clinical_reason NOT NULL`, `expires_at`, and `CHECK (reviewed_by IS NULL OR reviewed_by <> actor_user_id)` (self-review prohibited at DB level).

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `break_glass_overrides`, `role_permissions`, `audit_logs`.
- **APIs / Backend:** Emergency billing bypass, cross-department/cross-facility chart access middleware, scheduled/on-read expiry enforcement, review-queue endpoints.
- **Frontend:** Break-glass modal (clinical reason capture), emergency flags on billing/registration queues, post-incident review dashboard.

### 4. Available Choices
- **Eligibility:**
  - *Option 1 (Clinician-Led):* Only `doctor` (and optionally triage `nurse` / Emergency HOD) may trigger `cross_dept_chart` / `cross_facility_chart`; `doctor`, triage `nurse`, or authorized ER `receptionist`/`cashier` (with named responsible clinician) may trigger `emergency_billing`.
  - *Option 2 (Broad Clinical):* Any licensed clinician (`doctor`, `nurse`) may trigger all three override types.
- **Expiry (TTL):**
  - *Option 1 (`4 hours` default for chart overrides, `24 hours` for `emergency_billing` follow-up).*
  - *Option 2 (Fixed `12 hours` or `24 hours` across all override types, matching a shift).*
- **Independent Reviewer:**
  - *Option 1 (Domain-Split Review):* Clinical Director / HOD reviews `cross_dept_chart` & `cross_facility_chart`; Finance/Accountant + Clinical Director review `emergency_billing`.
  - *Option 2 (Single Governance Role):* Medical/Clinical Director or designated Compliance/Privacy Officer reviews all overrides.

### 5. Operational & Security Implications
- Shorter TTLs (`4h`) minimize exposure of sensitive charts if a clinician forgets to close a session, whereas `24h` avoids mid-shift lockouts during prolonged emergency stabilization.
- Allowing non-clinicians to trigger chart break-glass increases snooping risk; restricting chart overrides to `doctor` / triage `nurse` with mandatory `clinical_reason` aligns with `M1 Sec 3.10B p. 17` (*"responsible clinician"*).

### 6. Uncertainties Requiring Legal or Management Confirmation
- Maximum legally acceptable window for unreviewed emergency chart access and whether `emergency_billing` follow-up is owned by Finance, Social Work, or Reception.

### 7. Blocked Milestone 6C Tasks
- Break-glass permission seeding (`role_permissions`).
- Override TTL calculation and automatic expiration logic.
- Post-override review queue routing and SLA alerts.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Restrict `cross_dept_chart` and `cross_facility_chart` to `doctor` and triage `nurse`; allow `emergency_billing` by `doctor`, triage `nurse`, or ER `receptionist` (linking a responsible clinician); set TTL to **`4 hours`** for chart overrides (renewable with reason) and **`24 hours`** for `emergency_billing` follow-up; route reviews to **Clinical Director / HOD** (clinical) and **Finance Officer** (billing), with DB-enforced `reviewed_by <> actor_user_id`.

### 9. Exact Question for the Project Owner
> *"Which roles should be permitted to trigger `emergency_billing`, `cross_dept_chart`, and `cross_facility_chart` overrides, what expiry duration (e.g., 4h vs. 24h) should apply to each, and which role(s) must perform the mandatory independent post-override review?"*

### 10. Sign-Off Record
- **Decision #6:** **`APPROVED`**
- **Selected Option:** **`OPTION A — Emergency Override Eligibility, Expiry and Review`**
- **Owner's Decision:** `Approved Option A with all clinical break-glass, emergency billing, independent review, and security safeguards.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Safeguards:**
  1. **Clinical Break-Glass:**
     - Doctors and authorized triage nurses may initiate `cross_dept_chart` and `cross_facility_chart` overrides.
     - Clinical access expires after `4` hours.
     - Permit a maximum of one (`1`) renewal, requiring a new documented clinical reason.
     - Every override must identify the actor, patient, facility, visit, reason, and expiry.
  2. **Emergency Billing:**
     - A doctor, authorized triage nurse, or authorized ER receptionist/cashier may initiate `emergency_billing`.
     - A receptionist or cashier must identify the responsible clinician.
     - The `24`-hour period is a billing follow-up window only. It **must not** extend clinical chart access or grant additional clinical permissions.
     - Emergency treatment must never be blocked by billing or registration requirements.
  3. **Independent Review:**
     - Clinical overrides must be reviewed within `48` hours by an authorized clinical director or department head who is not the initiating actor.
     - Billing overrides must be reviewed within `48` hours by an authorized director of finance or accountant who is not the initiating actor.
     - Overdue reviews must be escalated to the Managing Director.
     - Record the reviewer, review outcome, timestamps, and audit history.
  4. **Security:**
     - Enforce least privilege, facility scope, non-self-review, and immutable audit history.
     - Flag unusual or repeated emergency access for investigation.
     - Never allow billing follow-up to extend clinical access.

---

## Decision 7: De-Privileging the Technical `admin` Account

### 1. Exact Decision Requiring Owner Approval
Approve **de-privileging the technical `admin` role** by removing legacy operational/clinical permissions (`reports.view`, `appointments.manage`, `billing.manage`, `admissions.manage`) and replacing `requireAdmin` / `requireAdminOrAnyPermission` shortcuts on operational routes with domain-specific permissions.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M21 Sec 21.2, p. 128` (`System Administrator`):** *"Manage system configuration, user accounts, roles, permissions, and technical settings. Clinical access must be separately granted where necessary."*
- **Guidebook — `M7 Sec 7.3, p. 48`:** System admins operate *"without automatically receiving unrestricted access to clinical records."*
- **Guidebook — `M21 Sec 21.7, p. 134` (`Managing Director`):** Has operational/financial dashboards without unrestricted medical records; `M21 p. 134` & `M1 p. 23`: administrators cannot delete or alter paid invoices or audit logs.
- **Current Codebase Evidence:**
  - `backend/src/services/roles.service.js` (`L18–26`): `PROTECTED_ADMIN_CORE_PERMISSIONS` defines `7` technical permissions (`users.view`, `users.create`, `users.update`, `users.deactivate`, `roles.manage`, `permissions.manage`, `audit.view`).
  - Currently in DB, `admin` holds `11` permissions: the `7` core admin permissions **plus** `4` legacy operational codes (`reports.view`, `appointments.manage`, `billing.manage`, `admissions.manage`).
  - `frontend/src/routes/AppRoutes.jsx` (`L94, 104, 114, 124, 136`) and `dashboard.routes.js` still rely on `requireAdmin` / `requireAdminOrAnyPermission` or legacy permission codes.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `permissions` (`is_deprecated`), `role_permissions`.
- **APIs / Backend:** `auth.middleware.js` (`requireAdmin` usage), `dashboard.routes.js`, operational endpoints.
- **Frontend:** `AppRoutes.jsx`, `navigation.js`, `permissions.js`.

### 4. Available Choices
- **Choice A (Strict De-Privileging — Documented `M21 Sec 21.2` & `M7 Sec 7.3`):** Strip the `4` legacy operational permissions (`reports.view`, `appointments.manage`, `billing.manage`, `admissions.manage`) from `admin` (leaving only the `7` `PROTECTED_ADMIN_CORE_PERMISSIONS` + technical/facility config permissions), deprecate legacy coarse codes (`is_deprecated = 1`), and replace `requireAdmin` on operational/clinical pages with domain permissions.
- **Choice B (Phased Transition — Deprecate Legacy Codes, Dual-Support During 6C):** Keep `admin` able to view operational dashboards temporarily during Milestone 6C transition while new operational roles (`managing_director`, `accountant`, `doctor`, `nurse`) are seeded, then remove `admin` operational access before production cutover.

### 5. Operational & Security Implications
- **Choice A:** Immediately enforces least privilege and protects patient privacy (`M7 Sec 7.3 p. 48`); requires ensuring at least one non-technical operational user (e.g., `managing_director` / `receptionist` / `doctor`) is seeded in test/production environments so operational screens remain accessible.
- **Choice B:** Avoids locking out single-user test workflows during 6C development, but delays full Guidebook compliance until cutover.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Confirmation that IT/System Administrators in production will **not** use the `admin` account for clinical, billing, or reception duties (if a user needs both, they must be explicitly granted separate roles/permissions per `M21 Sec 21.2 p. 128`).

### 7. Blocked Milestone 6C Tasks
- `permissions.is_deprecated` migration/data update and `role_permissions` cleanup for `admin`.
- Refactoring `AppRoutes.jsx`, `navigation.js`, and `dashboard.routes.js` off `requireAdmin`.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice A** (strict de-privileging of `admin` to technical/governance permissions only) paired with seeding dedicated operational test accounts for non-admin workflows.

### 9. Exact Question for the Project Owner
> *"Do you approve stripping the 4 legacy operational permissions (`reports.view`, `appointments.manage`, `billing.manage`, `admissions.manage`) from the technical `admin` role and removing `requireAdmin` bypasses from operational/clinical routes immediately in Milestone 6C?"*

### 10. Sign-Off Record
- **Decision #7:** **`APPROVED`**
- **Selected Option:** **`Option A — De-Privilege Technical `admin` (With Six Clarifications)`**
- **Owner's Decision:** `Approved Option A with all six clarifications.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Six Clarifications:**
  1. Remove `reports.view`, `appointments.manage`, `billing.manage`, and `admissions.manage` from the technical `admin` role only. Preserve their permission definitions in the global permission catalog for authorized operational and management roles.
  2. Retain the seven (`7`) protected technical administrator permissions (`users.view`, `users.create`, `users.update`, `users.deactivate`, `roles.manage`, `permissions.manage`, `audit.view`) and keep department configuration mutations under `requireAdmin` for now. Do not introduce `departments.manage` without a separately approved design.
  3. Replace the `requireAdmin` bypass on the operational overview dashboard with appropriate domain-specific reporting permissions. Technical administrators must not automatically receive operational, clinical, or financial dashboard access. Provide a technical administration landing page or redirect technical administrators to `/admin/users`.
  4. Any temporary privilege elevation must require an independent authorized approver, a documented reason, a defined expiry, and audit logging. The requesting administrator cannot approve their own elevation. The designated approver should be an authorized Managing Director or independent governance officer.
  5. Preserve `SELF_ADMIN_LOCKOUT` and `LAST_ADMIN_PROTECTED`. Use a documented, controlled recovery procedure instead of introducing a permanent unrestricted super-user.
  6. Before removing permissions from `admin`, verify that the required operational roles and authorized users have been provisioned and tested. Do not leave the hospital without access to essential operational dashboards.

---

## Decision 8: Patient/Guardian Portal KYC Channel & Legal Majority Age

### 1. Exact Decision Requiring Owner Approval
Define the **mandatory identity verification (KYC) channel** for patient portal activation (`staff_kyc`, `nida_otp`, `upid_otp`) and the **statutory legal majority age** (e.g., `18` years) and guardian consent rules for minors and incapacitated adults.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M1 Sec 3.2A, p. 6`:** *"For children who do not yet have a national or UPID identifier, Medlink should support an authorized temporary identification workflow."*
- **Guidebook — `M16.4, p. 89`:** References `NIDA` integration for identity verification.
- **Guidebook — `M18.2, p. 108`:** *"Each patient should securely access their own information and services, with appropriate support for authorized guardians or caregivers."*
- **Guidebook — `M21 Sec 21.2, p. 130` (`Patient` & `Guardian / Caregiver`):** *"Access specifically authorized information and services for a patient under applicable consent and verification rules."*
- **Important Gap:** The Guidebook does **not** mandate which KYC method is required at launch (`staff_kyc` vs. `nida_otp`) and does **not** state the exact numeric legal majority age (`18`).
- **Current DB Schema (`002_milestone_6_c2b.sql`):**
  - `patient_portal_accounts`: `verification_method ENUM('staff_kyc','nida_otp','upid_otp')`.
  - `patient_guardians`: `legal_basis`, `scope_mask LONGTEXT NULL DEFAULT NULL` (`CHECK (consent_status <> 'active' OR scope_mask IS NOT NULL)`), `expires_at`.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `patient_portal_accounts`, `patient_guardians`.
- **APIs / Backend:** Portal onboarding/verification endpoints, guardian consent validation, age-threshold auto-expiry/review logic.
- **Frontend:** Patient portal registration, staff-assisted KYC verification screen, guardian consent & scope management UI.

### 4. Available Choices
- **KYC Channel:**
  - *Choice A (`staff_kyc` Mandatory at Launch):* Hospital staff verify physical ID/NIDA/UPID in person before activating `patient_portal_accounts`; `nida_otp` / `upid_otp` added once external SMS/NIDA gateways are integrated.
  - *Choice B (Multi-Channel Self-Service + Staff Fallback):* Support `nida_otp` / `upid_otp` self-registration immediately alongside `staff_kyc` for patients without NIDA (e.g., children per `M1 Sec 3.2A p. 6`).
- **Legal Majority Age & Guardian Expiry:**
  - *Choice 1 (`18 years` statutory cutoff):* Auto-flag or expire `parent`/`guardian` consent when patient reaches `18` unless renewed under `adult_incapacity` / explicit adult consent.
  - *Choice 2 (Configurable age cutoff per policy, default `18`, with manual review rather than silent auto-revocation).*

### 5. Operational & Security Implications
- Relying on `nida_otp` without an active NIDA API / SMS gateway blocks portal onboarding; `staff_kyc` works immediately offline/in-clinic with high identity assurance.
- Without a defined majority-age rule, parents could retain unauthorized access to adult patients' sensitive clinical records after age 18.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Legal counsel confirmation of Rwandan statutory age of medical/digital consent (`18` years vs. emancipated minor exceptions) and acceptable KYC evidence for guardians.
- Availability and licensing status of NIDA API and SMS OTP gateway for `nida_otp`/`upid_otp`.

### 7. Blocked Milestone 6C Tasks
- Patient portal activation workflow and `verification_method` enforcement.
- Guardian consent lifecycle, `legal_basis` validation, and minor-to-adult transition rules.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **`staff_kyc` as the mandatory baseline verification method** at launch (supporting `nida_otp`/`upid_otp` as optional when gateway integrations are ready), and set **`18 years`** as the legal majority age triggering mandatory guardian-access review/expiry unless `adult_incapacity` or explicit adult consent is recorded.

### 9. Exact Question for the Project Owner
> *"Should `staff_kyc` be the required verification method for patient portal activation at launch (with `nida_otp`/`upid_otp` deferred until gateway integration), and do you confirm `18 years` as the legal majority cutoff for automatic guardian-access review/expiry?"*

### 10. Sign-Off Record
- **Decision #8:** **`APPROVED`**
- **Selected Option:** **`OPTION A — Staff-Assisted KYC at Launch (Legal Gate Preserved)`**
- **Owner's Decision:** `Approved Option A with mandatory staff-assisted KYC at launch and explicit Rwandan legal-counsel implementation gate.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Conditions:**
  1. Mandatory staff-assisted KYC (`staff_kyc`) at initial launch.
  2. Defer `nida_otp` / `upid_otp` verification until the relevant gateway integration is available and tested.
  3. Preserve temporary patient identification for children without National ID/UPID, with a documented reconciliation process.
  4. Require supporting documentation (`consent_doc_path`) for court-appointed (`court_legal_guardian`) or power-of-attorney (`medical_power_of_attorney`) guardians.
  5. Limit `emergency_designated` guardian authority to the active emergency episode.
  6. Support immediate guardian-consent revocation and enforce consent scope (`scope_mask`).
  7. **Do not** invent or implement a statutory majority age, medical consent age, digital consent age, or automatic guardian-expiry rule.
  8. **Outstanding Legal Implementation Gate:** Rwandan legal counsel must confirm statutory majority age, consent rules, emancipated-minor exceptions, and acceptable guardian documentation before those legal rules are implemented. *(Unresolved legal matters are not approved legal conclusions.)*

---

## Decision 9: Sensitive-Read Audit Scope, Retention, Deduplication & Hash-Chaining

### 1. Exact Decision Requiring Owner Approval
Define **(a)** which sensitive read/view/export events must be written to `audit_logs`, **(b)** the deduplication window for repeated `'view'` events, **(c)** audit log retention duration, and **(d)** whether to add cryptographic hash-chaining (`prev_hash` / `entry_hash`) to `audit_logs` before Phase 4 freezes DDL.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M1 Sec 3.16, p. 26`:** *"All material activities must be auditable."*
- **Guidebook — `M15.3, p. 85`:** *"Record who created, viewed, downloaded, modified, approved, shared, or archived a document."*
- **Guidebook — `M23.6, p. 158`:** *"record report generation, sensitive-data exports, and other relevant audit events."*
- **Guidebook — `M17.1, p. 92` & `M20.2, p. 114` (`Hospital Security / ICSR`):** *"Flag possible unauthorized entry... notify authorized security personnel."*
- **Guidebook — `M20.12, p. 125` & `M17.1, p. 93`:** Reference Rwandan privacy and retention obligations.
- **Important Gap:** The Guidebook does **not** prescribe exact retention years, `'view'` deduplication seconds, or cryptographic hash-chaining (`prev_hash` / `entry_hash`).
- **Architectural Constraint (`MILESTONE_6B_CLOSURE_AND_6C_READINESS.md`):** Adding `prev_hash CHAR(64)` and `entry_hash CHAR(64)` to `audit_logs` is conditional on owner approval and **must be decided before Phase 4 freezes DDL**.

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `audit_logs` (`action` ENUM extension for `view`/`export`/`download`, optional `prev_hash CHAR(64)`, `entry_hash CHAR(64)`).
- **APIs / Backend:** `audit.service.js`, `auditQuery.service.js`, document/chart/export middleware, ICSR security alerting.
- **Frontend:** Audit log viewer, security alert notifications.

### 4. Available Choices
- **Sensitive-Read Scope:**
  - *Option 1 (Targeted High-Sensitivity Reads):* Log `'view'`/`'download'`/`'export'` on patient charts/EMR, `patient_documents`, break-glass accesses, sensitive lab/HIV/mental-health results, and bulk HMIS/financial exports.
  - *Option 2 (All Clinical & Financial Reads):* Log every `GET` request touching any patient or financial table.
- **Deduplication Window:** e.g., `60–300 seconds` per `(user_id, entity_type, entity_id, action='view')` vs. no deduplication (`0s`).
- **Retention Period:** e.g., `7 years` (or `10 years` / statutory minimum per Rwandan health & financial law) online + archive.
- **Hash-Chaining:**
  - *Option A (Include `prev_hash`/`entry_hash` in `audit_logs`):* Strong tamper-evidence, but serializes/adds overhead to high-volume inserts.
  - *Option B (Omit Hash-Chaining, Rely on Append-Only DB Permissions):* Simpler, higher write throughput; relies on DB user privilege separation (`REVOKE UPDATE, DELETE` on `audit_logs`).

### 5. Operational & Security Implications
- Logging every `GET` without deduplication (Option 2 + `0s`) can bloat `audit_logs` rapidly and degrade query performance.
- Adding `prev_hash`/`entry_hash` later requires a schema migration and backfill; deciding now avoids reopening `audit_logs` DDL after Phase 4.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Legal/regulatory retention period required in Rwanda for medical audit logs and financial audit trails.
- Performance/tamper-evidence trade-off acceptance for `audit_logs` hash-chaining.

### 7. Blocked Milestone 6C Tasks
- Final `audit_logs` DDL (`action` ENUM + conditional `prev_hash`/`entry_hash`) prior to Phase 4 DDL freeze.
- Read-audit middleware, deduplication cache, retention/archival job, and ICSR alert rules.

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Targeted High-Sensitivity Reads** (charts, documents, break-glass, exports) with a **`60-second` view deduplication window** (never deduplicating `'download'`, `'export'`, or `'break_glass'`), confirm statutory retention (typically `7–10 years`), and **include `prev_hash`/`entry_hash`** only if formal tamper-evident audit compliance is required at launch.

### 9. Exact Question for the Project Owner
> *"Which read/export events require audit logging, what `'view'` deduplication window (e.g., 60s) and retention period (e.g., 7 or 10 years) are required, and should `audit_logs` include cryptographic hash-chaining (`prev_hash`/`entry_hash`) before Phase 4 freezes DDL?"*

### 10. Sign-Off Record
- **Decision #9:** **`APPROVED`**
- **Selected Option:** **`OPTION A, STRENGTHENED — Sensitive-Read Auditing, Scoped Deduplication & Tamper-Evidence`**
- **Owner's Decision:** `Approved Option A, Strengthened, with external integrity anchoring and explicit statutory retention legal gate.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Conditions:**
  1. Audit sensitive patient-chart and document reads, cross-facility lookups and reads, `restricted`/`confidential`/`sealed` record access, downloads, exports, prints, shares, and break-glass events.
  2. Never deduplicate downloads, exports, prints, shares, cross-facility access, break-glass events, or sensitive-class reads.
  3. Permit optional `60`-second deduplication **only** for routine `view` events, and **only after `session_jti` is stored and tested**. The deduplication key must include `(user_id, session_jti, facility_id, table_name, record_id, purpose)`.
  4. Include `prev_hash` and `entry_hash` in the Phase 4 audit design, together with an external integrity-anchoring design.
  5. Document that a database-only hash chain does not protect against a compromised database administrator or root account.
  6. Preserve append-only audit history and appropriate access controls.
  7. **Outstanding Legal Implementation Gate:** **Do not** invent a statutory audit-retention period. Rwandan legal counsel must confirm the applicable retention period before implementation. *(Unresolved legal retention rules are not approved legal conclusions.)*

---

## Decision 10: Protected System Roles vs. Facility-Customizable Roles

### 1. Exact Decision Requiring Owner Approval
Define **which system roles are permanently protected** from renaming/deletion, **whether facility admins may customize permissions on standard roles**, and **how facility-created custom roles are scoped and named**.

### 2. Current Documented Behavior & Guidebook Evidence
- **Guidebook — `M21 Sec 21.2, p. 130`:** *"The developer must allow hospitals to create additional roles and customize existing ones rather than permanently hardcoding the list above."*
- **Current Codebase Evidence (`backend/src/services/roles.service.js`, `L6–15`):** `PROTECTED_SYSTEM_ROLE_NAMES` currently hard-protects `8` roles (`admin`, `receptionist`, `nurse`, `doctor`, `lab`, `imaging`, `pharmacist`, `cashier`).
- **Current DB Schema (`002_milestone_6_c2b.sql` & Baseline):**
  - `roles` retains global `UNIQUE KEY name(name)` (preserving Stage 2C 1-row `'admin'` lock `WHERE name = 'admin' FOR UPDATE`).
  - C2B added `roles.role_category`, `roles.is_system`, and `roles.facility_id` (currently `NULL DEFAULT NULL` until backfilled/used in 6C).

### 3. Affected Database Objects, Permissions, APIs & Frontend Areas
- **Database:** `roles` (`name`, `role_category`, `is_system`, `facility_id`), `role_permissions`.
- **APIs / Backend:** `roles.service.js` (`PROTECTED_SYSTEM_ROLE_NAMES`, `deleteRole`, `updateRolePermissions`, custom-role creation & uniqueness handling).
- **Frontend:** Admin Role Management UI (create custom role, edit role permissions, facility-scoped role visibility).

### 4. Available Choices
- **Choice A (Protect Core `admin` + System Role Names/Deletion, Allow Permission Customization & Facility Custom Roles):** Keep `is_system = 1` roles protected from deletion/renaming (and protect `admin`'s `7` core permissions from removal), allow facility admins to customize non-core permissions or clone/create facility-scoped custom roles (`facility_id IS NOT NULL`, `is_system = 0`).
- **Choice B (Minimal Lock — Protect Only `admin`, Allow Full Editing/Deletion of Other Roles):** Restrict `PROTECTED_SYSTEM_ROLE_NAMES` to `admin` only, allowing hospitals to rename, customize, or deactivate any other role. *(Risk: breaks code or seed references that look up roles by fixed `name`.)*
- **Choice C (Global `is_system` Templates + Facility-Scoped Custom Copies):** System roles (`is_system = 1`, `facility_id IS NULL`) serve as read-only templates; facilities customize by creating facility-scoped custom roles (`facility_id = <id>`, `is_system = 0`) with facility-prefixed or scoped names.

### 5. Operational & Security Implications
- **Choice A:** Satisfies `M21 Sec 21.2 p. 130` (customizable + additional roles) while protecting system stability, `admin` lockouts, and SoD baselines. Note: because `roles` has a global `UNIQUE KEY name(name)`, facility-created roles across different facilities cannot share the exact same `name` string unless namespaced (e.g., `fac1_triage_lead`) or the unique index is later evolved to `(facility_id, name)`.
- **Choice B:** Maximum flexibility, but high risk of breaking hardcoded role references or SoD rules if a standard role is deleted/renamed.
- **Choice C:** Prevents one facility's permission edits from affecting another facility in a multi-facility deployment, at the cost of requiring role-cloning UX.

### 6. Uncertainties Requiring Legal or Management Confirmation
- Whether hospitals in a multi-facility group should be allowed to modify global system roles directly or only create/edit facility-scoped custom roles.

### 7. Blocked Milestone 6C Tasks
- `roles.service.js` updates for `is_system`, `role_category`, and `facility_id`.
- Custom role creation/editing rules and uniqueness strategy (`UNIQUE KEY name(name)` vs. facility namespacing).

### 8. Technical Recommendation *(Non-Binding Assessment)*
Adopt **Choice A** for single-facility launch (evolving to **Choice C** template-cloning if multi-facility launch is chosen in Decision 5): keep `is_system = 1` roles non-deletable/non-renamable, lock `admin`'s `7` `PROTECTED_ADMIN_CORE_PERMISSIONS`, and allow creating facility-scoped custom roles (`is_system = 0`, `facility_id IS NOT NULL`).

### 9. Exact Question for the Project Owner
> *"Should standard system roles (`is_system = 1`) remain protected from deletion/renaming while allowing hospitals to customize their permissions and create facility-scoped custom roles (`is_system = 0`), or should system roles be immutable templates that facilities must clone to customize?"*

### 10. Sign-Off Record
- **Decision #10:** **`APPROVED`**
- **Selected Option:** **`OPTION A — Protected Core System Roles & Guarded Facility Customization`**
- **Owner's Decision:** `Approved Option A with explicit role-classification implementation gate for business roles.`
- **Approval Date:** `2026-12-08`
- **Approval Status:** **`APPROVED`**
- **Approved Policy & Conditions:**
  1. Preserve the existing eight (`8`) protected system roles (`admin`, `receptionist`, `nurse`, `doctor`, `lab`, `imaging`, `pharmacist`, `cashier`). They must not be deleted or renamed through ordinary facility administration.
  2. Permit authorized customization of editable role templates and creation of facility-scoped custom roles.
  3. Facility-created roles must be facility-scoped, audited, and prevented from granting permissions outside the facility's authority.
  4. Respect the existing globally unique `roles.name` constraint when designing names for facility-specific roles. Do not change the database schema without separate approval.
  5. Enforce protected administrative permissions (preserving Decision #7's seven protected admin permissions), separation-of-duties rules, and Decision #7's anti-self-elevation safeguards.
  6. Support controlled, time-bound delegated assignments where separately authorized and designed.
  7. **Outstanding Role-Classification Implementation Gate:** Do **not** automatically classify `Accountant`, `Main Storekeeper`, `Clinical Storekeeper`, `Blood Bank Staff`, `HMIS Officer`, or other business roles as protected system roles. Their protected/template/custom classification must be explicitly resolved before implementation.
  8. A facility-custom role must not grant HMIS clinical-write authority or automatically give general laboratory personnel Blood Bank privileges.
  9. Audit all role creation, modification, assignment, revocation, and delegation.

---

## Final Approval Summary

| # | Decision | Owner's Decision | Approval Date | Approval Status |
| :--- | :--- | :--- | :--- | :--- |
| **1** | Cashier vs. Receptionist vs. Accountant Responsibilities | Approved Option A | 2026-12-08 | **`APPROVED`** |
| **2** | Main/Clinical Storekeeper, Blood Bank & HMIS Role Structure | Approved Option C | 2026-12-08 | **`APPROVED`** |
| **3** | Monetary Approval Thresholds (RWF) & Workflow Routing | Approved Option C (no fixed RWF thresholds) | 2026-12-08 | **`APPROVED`** |
| **4** | Multi-Facility Patient Sharing vs. Facility Siloing | Approved Option B (MPI + isolated records) | 2026-12-08 | **`APPROVED`** |
| **5** | Single-Facility vs. Multi-Facility Launch & `admin` Default Scope | Approved Option A (provisional: St. Michel) | 2026-12-08 | **`APPROVED`** |
| **6** | Emergency Override Eligibility, Expiry (TTL) & Independent Review | Approved Option A (4h clinical / 24h billing / 48h review) | 2026-12-08 | **`APPROVED`** |
| **7** | De-Privileging the Technical `admin` Account | Approved Option A (6 clarifications) | 2026-12-08 | **`APPROVED`** |
| **8** | Patient/Guardian Portal KYC Channel & Legal Majority Age | Approved Option A (legal gate preserved) | 2026-12-08 | **`APPROVED`** |
| **9** | Sensitive-Read Audit Scope, Retention, Deduplication & Hash-Chaining | Approved Option A, Strengthened (retention legal gate preserved) | 2026-12-08 | **`APPROVED`** |
| **10** | Protected System Roles vs. Facility-Customizable Roles | Approved Option A (role-classification gate preserved) | 2026-12-08 | **`APPROVED`** |
