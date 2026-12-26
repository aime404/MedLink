# MEDLINK — Module 5A Completion Report
## Critical Appointment Facility & Department Security Remediation

**Date:** 2026-12-26  
**Database:** `medlink_test` ONLY (production `medlink` was never accessed, queried, or modified)  
**Pre-Module-5A Backup:** `database/backups/medlink_test_pre_module5a_20261226.sql` (`3.6M`, SHA-256 `be274fb269f91682387a51f10a866f134ec8cf6e3be0b78679d889fa35ea484e`)  
**Schema Migrations:** None required (existing `appointments.facility_id`, `departments.facility_id`, `services.facility_id`, `patients.registered_facility_id`, `user_roles`, and `users.primary_facility_id` columns support the remediation).  
**Git History:** Untouched (no commit, push, reset, clean, stash, or rebase performed).

---

## Final Decision

**B — VERIFIED WITH FOLLOW-UPS**

All **critical** multi-facility and department-scope vulnerabilities in `appointments.controller.js`, `appointments.service.js`, `dashboard.controller.js`, and `dashboard.service.js` are resolved and verified. Non-critical Module 5 feature gaps identified in the baseline audit (patient portal slot discovery, schedule/leave validation, dual reminders, and `requested`/`pending_confirmation`/`rescheduled` lifecycle statuses) remain cleanly scoped for Stages 5B–5C.

---

## 1. Files Changed

| File | Summary of Changes |
|---|---|
| `backend/src/services/reportScope.service.js` | Added `resolveAppointmentScope(user, requiredPermissions, requestedFacilityId, requestedDepartmentId)` combining `resolveReportFacilityScope` with department-only `scope_type = 'department'` enforcement (`allowedDepartmentIds`). |
| `backend/src/controllers/appointments.controller.js` | Enforced `resolveAppointmentScope` across `listAppointments`, `getAppointmentById`, `createAppointment`, `updateAppointment`, `cancelAppointment`, and `checkInAppointment`; passes server-derived `facilityIds`, `targetFacilityId`, and `allowedDepartmentIds`, rejecting manipulated cross-facility `facility_id` values with HTTP `403`. |
| `backend/src/services/appointments.service.js` | Applied facility & department scope filters to `listAppointments` (including `summaryRows` and `countRow`), `getAppointmentById`, `createAppointment`, `updateAppointment`, `cancelAppointment`, and `checkInAppointment` (including duplicate check-in `409 ALREADY_CHECKED_IN` guard); updated `validateAppointmentRefs` to enforce same-facility consistency across patient, department, doctor, and service. |
| `backend/src/controllers/dashboard.controller.js` | Enforced `resolveAppointmentScope` in `getAppointments` analytics endpoint. |
| `backend/src/services/dashboard.service.js` | Applied `COALESCE(a.facility_id, d.facility_id)` and `a.department_id` scope filters across all aggregate queries (`summaryRow`, `byDeptRows`, `byDoctorRows`, `dailyRows`) in `getAppointmentsAnalytics`. |
| `backend/tests/module5aAppointmentFacilitySecurity.test.js` | Added comprehensive 13-scenario live MariaDB (`medlink_test`) multi-facility and department-scope security suite. |

---

## 2. Secured Endpoints & Authorization Behavior

- `GET /api/appointments`: Restricted to authorized `facilityIds` and `allowedDepartmentIds`; summary counts are scoped identically so cross-facility totals are never leaked. Explicit `?facility_id=` or `?department_id=` outside scope returns `403`.
- `GET /api/appointments/:id`: Verifies appointment facility & department ownership before returning details (`403` on mismatch).
- `POST /api/appointments`: Resolves trusted facility scope, verifies department, patient, doctor, and service all belong to the authorized facility, and persists `facility_id`.
- `PATCH /api/appointments/:id`: Locks appointment row `FOR UPDATE`, verifies facility & department ownership, blocks facility reassignment (`403`), and validates any changed references against the appointment's facility.
- `POST /api/appointments/:id/cancel`: Locks row `FOR UPDATE`, verifies facility & department ownership, preserves `cancellation_reason` and `audit_logs`.
- `POST /api/appointments/:id/check-in`: Verifies facility & department ownership, prevents duplicate check-in (`409 ALREADY_CHECKED_IN`), and preserves atomic visit/queue creation.
- `GET /api/admin/dashboard/appointments`: Enforces facility and department scope across all summary KPIs, status breakdowns, department/doctor breakdowns, and daily trends.

---

## 3. Verification Results

| Check | Result |
|---|---|
| `backend/tests/module5aAppointmentFacilitySecurity.test.js` (13 scenarios) | **1/1 passed** |
| Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js`) | **163/163 passed** across **25 suites** |
| Full Frontend Test Suite (`node --test frontend/tests/*.test.mjs`) | **59/59 passed** across **16 suites** |
| Frontend Production Build (`cd frontend && npm run build`) | **Passed** (`vite build`, `24.25s`) |
| `medlink_test` Database & Trial Balance Integrity | `active_db = medlink_test`, `total_appointments = 2` (preserved), `dup_appt_visits = 0`, `unbalanced_jes = 0`, `tb_debit = 391100.00`, `tb_credit = 391100.00`, `tb_diff = 0.00` |
| Production `medlink` Isolation | **Confirmed untouched** |

---

## 4. Remaining Non-Critical Follow-Ups (Deferred to Stages 5B–5C)
- **Important:** `patientPortal.service.js` (`bookPortalAppointment`) reference/facility validation and `staff_schedules` / `hr_leave_requests` availability checks; online portal slot discovery and postponement requests; `appointments.status` ENUM expansion (`requested`, `pending_confirmation`, `rescheduled`); dual patient reminders (`stage5fNotifications.service.js`).
- **Minor:** Triggering `googleCalendar.syncAppointmentToGoogle` from portal booking/cancellation/postponement paths.
