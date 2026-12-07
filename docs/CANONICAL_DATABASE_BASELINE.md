# MEDLINK — Canonical Database Baseline

- **Status:** Approved Canonical Baseline (`32` verified tables / `11` verified permissions)
- **Database Name:** `medlink`
- **Server Version:** `10.4.28-MariaDB` (`utf8mb4`, `InnoDB` across all 32 base tables; `0` views, `0` triggers, `0` MEDLINK routines)
- **Authoritative Reference Note:** See [BACKEND_API_DOCUMENTATION.md](./BACKEND_API_DOCUMENTATION.md) for Milestone 2–3 API endpoints.

---

## 1. Historical Schema Recovery Statement & Discrepancies

The original Windows host and its MEDLINK database backup (`database/backups/medlink_pre_migration_001.sql` and `medlink_schema.sql`) are no longer accessible, and the original historical schema could not be recovered from Git history (`9fd0475`, `51e0b62`) or local files on this Mac.

Accordingly, the verified live **`32`-table** database and **`11` permission codes** are formally adopted as the canonical MEDLINK database baseline:

- **Table Count Discrepancy (`41` documented vs `32` verified):** Earlier documentation (`docs/BACKEND_API_DOCUMENTATION.md`) referenced `41` tables. On this host, `26` original operational/authentication tables were present alongside `6` reconstructed tables (`32` total). The remaining **9 historical tables** are unavailable (`NOT VERIFIED / MISSING`) and have not been invented or silently recreated.
- **Permissions Discrepancy (`21` documented vs `11` verified):** Earlier documentation referenced `21` total permissions. Only the **11 permission codes** verified across the backend and frontend codebase are seeded in the canonical baseline. The remaining **10 historical permission codes** are unavailable (`NOT VERIFIED / MISSING`) and have not been invented or silently recreated.

---

## 2. Verified 32 Tables (Engine & Collation)

### 2A. Original Tables (`26` tables — `InnoDB`, `utf8mb4_unicode_ci`)

1. `audit_logs` (`id`, `user_id`, `action`, `table_name`, `record_id`, `old_value`, `new_value`, `reason`, `created_at`)
2. `certificates` (`id`, `doc_ref`, `cert_type`, `prefix_note`, `patient_id`, `visit_id`, `doctor_id`, `content`, `qr_token`, `issued_at`)
3. `clinical_comments` (`id`, `visit_id`, `user_id`, `comment`, `created_at`)
4. `consultations` (`id`, `visit_id`, `doctor_id`, `complaints`, `physical_exam`, `clinical_notes`, `treatment_plan`, `received_at`, `created_at`)
5. `consultation_diagnoses` (`consultation_id`, `diagnosis_id`, `is_primary`)
6. `departments` (`id`, `name`, `type`, `is_active` — `is_active TINYINT(1) NOT NULL DEFAULT 1` added via [001_admin_dashboard_extensions.sql](../database/migrations/001_admin_dashboard_extensions.sql))
7. `diagnoses` (`id`, `name`, `category`, `icd11_code`, `hmis_group`, `is_active`)
8. `drugs` (`id`, `code`, `name`, `unit`, `unit_price`, `stock_qty`)
9. `insurers` (`id`, `name`, `tariff_group_id`, `copay_percent`)
10. `invoices` (`id`, `invoice_no`, `visit_id`, `total_amount`, `insurance_amount`, `patient_amount`, `status`, `created_at`)
11. `invoice_items` (`id`, `invoice_id`, `service_order_id`, `prescription_id`, `description`, `quantity`, `unit_price`, `line_total`)
12. `patients` (`id`, `patient_no`, `full_name`, `sex`, `date_of_birth`, `national_id`, `phone`, `district`, `sector`, `cell`, `village`, `nationality_group`, `in_catchment_area`, `blood_group`, `allergies`, `chronic_diseases`, `qr_token`, `created_by`, `created_at`)
13. `patient_documents` (`id`, `patient_id`, `visit_id`, `doc_type`, `file_path`, `uploaded_by`, `created_at`)
14. `patient_insurances` (`id`, `patient_id`, `insurer_id`, `card_number`, `principal_name`, `amount_limit`, `is_active`, `added_at`)
15. `payments` (`id`, `invoice_id`, `payer_name`, `amount`, `method`, `received_by`, `receipt_no`, `paid_at`)
16. `prescriptions` (`id`, `visit_id`, `drug_id`, `prescribed_by`, `dose`, `frequency`, `duration_days`, `quantity`, `unit_price`, `status`, `dispensed_by`, `dispensed_at`, `created_at`)
17. `roles` (`id`, `name`)
18. `services` (`id`, `rhic_code`, `ichi_code`, `speciality`, `name`, `service_type`)
19. `service_orders` (`id`, `visit_id`, `service_id`, `ordered_by`, `quantity`, `unit_price`, `status`, `not_performed_reason`, `result_text`, `result_by`, `result_at`, `created_at`)
20. `service_prices` (`service_id`, `tariff_group_id`, `price_level1`, `price_level2`, `price_level3`)
21. `tariff_groups` (`id`, `code`, `name`)
22. `transfers` (`id`, `visit_id`, `receiving_facility`, `receiving_service`, `contact_person`, `contact_phone`, `transfer_type`, `reason`, `clinical_summary`, `treatment_received`, `decided_at`, `referred_by`, `extra_cost`)
23. `triage` (`id`, `visit_id`, `nurse_id`, `bp_systolic`, `bp_diastolic`, `heart_rate`, `resp_rate`, `temperature`, `spo2`, `weight_kg`, `height_cm`, `notes`, `sent_to_doctor_id`, `urgent`, `created_at`)
24. `users` (`id`, `full_name`, `email`, `password_hash`, `department_id`, `license_no`, `signature_image`, `stamp_image`, `is_active`, `created_at`)
25. `user_roles` (`user_id`, `role_id`)
26. `visits` (`id`, `visit_no`, `patient_id`, `patient_insurance_id`, `visit_type`, `is_new_case`, `status`, `admitted_by`, `admitted_at`, `bed_no`, `discharge_status`, `discharged_at`, `reopened_count`, `created_by`, `created_at`)

### 2B. Reconstructed Tables (`6` tables — `InnoDB`, `utf8mb4_general_ci`)

*(Core columns and ENUM values referenced by verified backend SQL queries in `backend/src/services/*.js` were derived from the existing backend implementation. The following structural scaffolding columns/values were **not** independently recovered from the historical schema and are **unverified historical design details**: `admissions.patient_id`, `admissions.admitted_at`, `admissions.status` values `'discharged'` and `'transferred'`, `appointments.patient_id`, `appointments.created_at`, and `beds.bed_number`. Any additional columns that may have existed in the unavailable 41-table schema are also unverified.)*

27. `admissions` (`id`, `patient_id`, `bed_id`, `status` `ENUM('admitted','discharged','transferred')`, `admitted_at`)
28. `appointments` (`id`, `patient_id`, `department_id`, `doctor_id`, `appointment_date`, `status` `ENUM('scheduled','confirmed','checked_in','completed','cancelled','no_show')`, `created_at`)
29. `beds` (`id`, `ward_id`, `bed_number`, `status` `ENUM('available','occupied','maintenance','reserved')`)
30. `permissions` (`id`, `permission_code`, `permission_name`, `module_name`, `description`, `created_at`)
31. `role_permissions` (`role_id`, `permission_id`)
32. `wards` (`id`, `ward_name`, `ward_type`, `department_id`, `is_active`)

---

## 3. Existing 8 System Roles (`medlink.roles`)

All 8 roles are protected system roles enforced by lowercase name in `backend/src/services/roles.service.js`:

1. `admin`
2. `receptionist`
3. `nurse`
4. `doctor`
5. `lab`
6. `imaging`
7. `pharmacist`
8. `cashier`

---

## 4. Existing 11 Canonical Permission Codes (`medlink.permissions`)

Currently seeded in `medlink.permissions` and assigned to `admin` via `role_permissions` (`0` permissions currently assigned to the other 7 roles):

| # | `permission_code` | `permission_name` | `module_name` | Admin Core Guard |
|---|---|---|---|---|
| 1 | `users.view` | View Users | Administration | Protected (`roles.service.js`) |
| 2 | `users.create` | Create Users | Administration | Protected (`roles.service.js`) |
| 3 | `users.update` | Update Users | Administration | Protected (`roles.service.js`) |
| 4 | `users.deactivate` | Deactivate Users | Administration | Protected (`roles.service.js`) |
| 5 | `roles.manage` | Manage Roles | Administration | Protected (`roles.service.js`) |
| 6 | `permissions.manage` | Manage Permissions | Administration | Protected (`roles.service.js`) |
| 7 | `audit.view` | View Audit Logs | Administration | Protected (`roles.service.js`) |
| 8 | `reports.view` | View Reports | Analytics | Standard |
| 9 | `appointments.manage` | Manage Appointments | Appointments | Standard |
| 10 | `billing.manage` | Manage Billing | Billing | Standard |
| 11 | `admissions.manage` | Manage Admissions | Inpatient | Standard |

*(Seeded reference data also verified in `tariff_groups`: `RAMA_MMI`, `PRIVATE`, `EAST_AFRICA`, `AFRICANS`, `WORLD`.)*

---

## 5. Existing Foreign Keys, Indexes & Constraints

- **Primary Keys:** Single-column `id` on `28` tables; composite PKs on `consultation_diagnoses(consultation_id, diagnosis_id)`, `role_permissions(role_id, permission_id)`, `service_prices(service_id, tariff_group_id)`, and `user_roles(user_id, role_id)`.
- **Unique Indexes:** `certificates(doc_ref)`, `certificates(qr_token)`, `departments(name)`, `drugs(code)`, `insurers(name)`, `invoices(invoice_no)`, `patients(patient_no)`, `patients(qr_token)`, `payments(receipt_no)`, `permissions(permission_code)`, `roles(name)`, `services(rhic_code)`, `tariff_groups(code)`, `users(email)`, `visits(visit_no)`.
- **Check Constraints:** `audit_logs(old_value, new_value)`, `certificates(content)`, and `consultations(physical_exam)` enforce `json_valid(...)`.
- **Foreign Keys (`40` total):**
  - Reconstructed tables:
    - `beds.fk_beds_ward`: `ward_id -> wards(id)` (`ON UPDATE RESTRICT ON DELETE CASCADE`)
    - `role_permissions.fk_rp_role`: `role_id -> roles(id)` (`ON UPDATE RESTRICT ON DELETE CASCADE`)
    - `role_permissions.fk_rp_perm`: `permission_id -> permissions(id)` (`ON UPDATE RESTRICT ON DELETE CASCADE`)
  - Original tables (all `ON UPDATE RESTRICT ON DELETE RESTRICT`):
    - `certificates`: `patient_id -> patients(id)`, `doctor_id -> users(id)`
    - `clinical_comments`: `visit_id -> visits(id)`, `user_id -> users(id)`
    - `consultations`: `visit_id -> visits(id)`, `doctor_id -> users(id)`
    - `consultation_diagnoses`: `consultation_id -> consultations(id)`, `diagnosis_id -> diagnoses(id)`
    - `insurers`: `tariff_group_id -> tariff_groups(id)`
    - `invoices`: `visit_id -> visits(id)`
    - `invoice_items`: `invoice_id -> invoices(id)`, `service_order_id -> service_orders(id)`, `prescription_id -> prescriptions(id)`
    - `patients`: `created_by -> users(id)`
    - `patient_documents`: `patient_id -> patients(id)`, `visit_id -> visits(id)`
    - `patient_insurances`: `patient_id -> patients(id)`, `insurer_id -> insurers(id)`
    - `payments`: `invoice_id -> invoices(id)`, `received_by -> users(id)`
    - `prescriptions`: `visit_id -> visits(id)`, `drug_id -> drugs(id)`
    - `service_orders`: `visit_id -> visits(id)`, `service_id -> services(id)`, `ordered_by -> users(id)`
    - `service_prices`: `service_id -> services(id)`, `tariff_group_id -> tariff_groups(id)`
    - `transfers`: `visit_id -> visits(id)`
    - `triage`: `visit_id -> visits(id)`, `nurse_id -> users(id)`, `sent_to_doctor_id -> users(id)`
    - `users`: `department_id -> departments(id)`
    - `user_roles`: `user_id -> users(id)`, `role_id -> roles(id)`
    - `visits`: `patient_id -> patients(id)`, `patient_insurance_id -> patient_insurances(id)`, `created_by -> users(id)`
- **Additional Secondary Indexes:** `audit_logs(user_id)`, `audit_logs(table_name, record_id)`, `diagnoses(name)`, `patients(full_name)`, `patients(phone)`, `services(name)`, `services(speciality)`, `visits(status)`, plus backing indexes on all FK columns above.

---

## 6. Known Schema Limitations

1. **Collation Split:** The `26` original tables use `utf8mb4_unicode_ci`, whereas the `6` reconstructed tables use `utf8mb4_general_ci`.
2. **Missing Foreign Keys & Indexes on Reconstructed Tables:**
   - `appointments` has no foreign keys or secondary indexes on `patient_id`, `department_id`, `doctor_id`, `appointment_date`, or `status`.
   - `wards` has no foreign key or index on `department_id`, and no unique constraint on `ward_name`.
   - `admissions` has no foreign keys or secondary indexes on `patient_id`, `bed_id`, or `status`.
3. **Unconstrained Actor Columns in Original Tables:** `audit_logs.user_id`, `prescriptions.prescribed_by`, `prescriptions.dispensed_by`, `service_orders.result_by`, `patient_documents.uploaded_by`, `transfers.referred_by`, and `visits.admitted_by` lack foreign keys to `users(id)`.
4. **Delete Rule Mismatch (`beds.fk_beds_ward`):** Uses `ON DELETE CASCADE` rather than `ON DELETE RESTRICT` used across clinical/administrative tables.
5. **No Migration Tracking Ledger:** No `schema_migrations` table exists yet; only [001_admin_dashboard_extensions.sql](../database/migrations/001_admin_dashboard_extensions.sql) exists in `database/migrations/`.
6. **Unsupported Functional Areas:** `refunds`, `credit_notes`, `expenses`, `invoices.due_date`, `beds.room`, `beds.status='cleaning_required'`, `appointments.status` `'requested'|'rescheduled'`, HR attendance, equipment/assets, customer feedback, and ICSR/IoT tables do not exist in the current schema (explicitly reported by `backend/src/services/dashboard.service.js`).

---

## 7. MariaDB `10.4.28` System-Table Mismatch (`ERROR 1558`)

- **Detected State:** Running `10.4.28-MariaDB` (`100428`) against a `mysql` system schema initialized under MariaDB `10.1.8` (`100108`).
- **Observed Symptom:** `SHOW PROCEDURE STATUS` and queries against `information_schema.routines` fail with:
  `ERROR 1558 (HY000): Column count of mysql.proc is wrong. Expected 21, found 20. Created with MariaDB 100108, now running 100428. Please use mysql_upgrade to fix this error`
- **Verified Details:** `mysql.proc` has `20` columns (missing the `aggregate` column added in MariaDB `10.3.3`) and contains `2` rows in database `test` (`0` in `medlink`). Additionally, `mysql.global_priv` is absent and `mysql.user` remains a `46`-column MyISAM table.
- **Impact on Backups:** `mysqldump --routines` fails while `ERROR 1558` is active; logical `medlink` backups must omit `--routines` (and `--events`, since `event_scheduler` is `OFF` with `0` events) until `mysql_upgrade` is completed after a verified cold physical backup.
