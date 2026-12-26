# MEDLINK — Module 5 Baseline Audit: Online Appointment Booking

**Audit Date:** 2026-12-26  
**Scope:** Strictly read-only audit against `MEDLINK GUIDEBOOK-1.pdf` (Module 5, pages 41–43; referenced as pages 40–42 in prompt) and Module 1B / 1F integrations.  
**Database Inspected:** `medlink_test` (`SELECT DATABASE() = 'medlink_test'`). Production `medlink` was **never** accessed, queried, or modified.  
**Git Status:** Uncommitted Stage 2B–2D inpatient/monitoring work present in working tree; no files modified or committed during this audit.

---

## Final Decision

**C — CRITICAL REMEDIATION REQUIRED**

Although core appointment CRUD, check-in-to-visit linkage, patient portal authentication/guardian scope, and Module 1F Google Calendar code exist and pass their existing tests, **critical facility-isolation and booking-integrity gaps** exist in the appointment controller, analytics service, and portal booking path that must be remediated before completing the remaining Module 5 features.

---

## 1. Guidebook Requirements vs. Existing Implementation

| Guidebook Area (Module 5) | Status | Existing Implementation & Source Files |
|---|---|---|
| **5.1 Online Booking & Doctor Availability** | **Partial** | `backend/src/routes/patientPortal.routes.js` (`GET /me`, `POST /appointments`, `POST /appointments/:id/cancel`), `backend/src/services/patientPortal.service.js` (`resolveAuthorizedPatientScope`, `bookPortalAppointment`, `cancelPortalAppointment`), `frontend/src/pages/PatientPortalPage.jsx`. Patients can submit a date/time/reason and cancel `scheduled` appointments, and guardian access is enforced via `patient_guardians`. However, the portal has **no** endpoint/UI to browse doctors, specialties, departments, services, or available slots, **no** insurance confirmation during booking, **no** reference validation on `facility_id`/`department_id`/`doctor_id` in `bookPortalAppointment`, and **no** integration with `staff_schedules` or `hr_leave_requests`. |
| **5.2 Appointment Management & Confirmation** | **Partial** | `backend/src/routes/appointments.routes.js`, `backend/src/controllers/appointments.controller.js`, `backend/src/services/appointments.service.js`, `frontend/src/pages/AppointmentsPage.jsx`. Receptionists/clinicians can list, view, create, confirm, reschedule, cancel (with reason), and check in appointments. **Missing:** facility-level isolation in `appointments.controller.js`; patient portal postponement/reschedule request workflow; doctor schedule/leave enforcement. |
| **5.3 Google Calendar Integration & Reminders** | **Partial (Code Only / Dual Reminders Missing)** | `backend/src/services/googleCalendar.service.js`, `backend/src/routes/googleCalendar.routes.js`. Module 1F OAuth, AES-256-GCM token encryption, PHI-free payloads (`buildCalendarEventPayload`), `appointment_calendar_syncs` retry/deduplication, and expired/revoked handling are implemented in code, and `appointments.service.js` calls `syncAppointmentToGoogle` non-blockingly. **Live integration:** Not configured (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` missing; `0` connections in `medlink_test`). **Reminders:** `stage5fNotifications.service.js` (`appointment_reminders`) sends only **1** in-app notification to `doctor_id` (`CURDATE()` to `+1 DAY`), **not** two configurable patient reminders (SMS/email/WhatsApp) before the scheduled time. |
| **5.4 Appointment Status & Workflow** | **Partial** | `appointments.status` ENUM is `('scheduled','confirmed','checked_in','completed','cancelled','no_show')`. **Missing Guidebook statuses:** `requested`, `pending_confirmation`, and `rescheduled`. Check-in atomically links to `visits` + `visit_queues` via `visitsService.openVisit` (`visit_source = 'appointment'`, `appointment_id`) and prevents duplicate active visits. |
| **5.5 Dashboards & Reports** | **Partial** | `backend/src/services/dashboard.service.js` (`getAppointmentsAnalytics`), `frontend/src/pages/AppointmentsAnalyticsPage.jsx`. Reports totals, today count, status counts, by-department, by-doctor, and daily trend. **Missing:** facility scoping in `getAppointmentsAnalytics`, appointment type breakdown, postponement counts, waiting times, and doctor availability metrics. |
| **5.6 User Roles & Integration** | **Partial** | RBAC permissions (`appointments.*`, `portal.*`, `calendar.google.*`, `visits.create`) and `audit_logs` are enforced on routes/services. **Missing:** facility-scope enforcement on staff appointment endpoints & analytics. |

---

## 2. Critical, Important, and Minor Findings

### Critical Findings
1. **Missing Facility Isolation on Staff Appointment Endpoints (`appointments.controller.js`):**
   - `listAppointments`, `getAppointmentById`, `createAppointment`, `updateAppointment`, `cancelAppointment`, and `checkInAppointment` in `backend/src/controllers/appointments.controller.js` never invoke `resolveReportFacilityScope` or pass `facilityIds` to `appointments.service.js`. Any authenticated user with `appointments.view` / `appointments.update` / `appointments.cancel` can view or mutate appointments belonging to another facility.
2. **Missing Facility Isolation on Appointment Analytics (`dashboard.service.js`):**
   - `getAppointmentsAnalytics` in `backend/src/services/dashboard.service.js` accepts `from`, `to`, `departmentId`, `doctorId`, `status`, but applies no `facility_id` scope filter.

### Important Findings
3. **Unvalidated Booking References & Missing Schedule/Leave Checks (`patientPortal.service.js` & `appointments.service.js`):**
   - `bookPortalAppointment` does not verify that `facility_id`, `department_id`, or `doctor_id` exist, are active, or belong to the same facility, nor does it accept `service_id` or insurance details.
   - Neither `appointments.service.js` (`checkSlotConflicts`) nor `patientPortal.service.js` queries `staff_schedules` (working days/hours) or `hr_leave_requests` (approved doctor leave), allowing bookings during off-hours or approved leave.
4. **Incomplete Guidebook 5.4 Status Lifecycle:**
   - `appointments.status` lacks `requested`, `pending_confirmation`, and `rescheduled` (currently `scheduled` is used for initial bookings, and rescheduling keeps `scheduled`/`confirmed`).
5. **Online Portal Slot Discovery & Postponement Missing (`PatientPortalPage.jsx` & `patientPortal.routes.js`):**
   - Patients cannot view available doctors, specialties, departments, services, or open time slots, and cannot request postponement/rescheduling through the portal.
6. **Dual Patient Appointment Reminders Missing (`stage5fNotifications.service.js`):**
   - Guidebook 5.3 requires **two** appointment reminders before the scheduled time across configured channels (SMS, email, WhatsApp) plus doctor/receptionist notifications on booking changes. Currently `appointment_reminders` only notifies `doctor_id` once in-app; `notification_provider_configs` has `email` (`mock`, `is_enabled = 0`), `sms` (`mock`, `is_enabled = 0`), and no WhatsApp provider.
7. **Analytics Gaps (`getAppointmentsAnalytics` / `AppointmentsAnalyticsPage.jsx`):**
   - Missing appointment type, postponement count, waiting time metrics, and doctor availability reporting.

### Minor Findings
8. **Portal Booking `googleCalendar` Hook:**
   - `bookPortalAppointment` and `cancelPortalAppointment` do not trigger `googleCalendar.syncAppointmentToGoogle` (only `appointments.service.js` does), so portal cancellations/bookings would not enqueue calendar syncs until confirmed/updated by staff.

---

## 3. Existing Verification Evidence

All existing relevant tests were executed read-only against `medlink_test` and passed:
- **Backend (`cd backend && node --test --test-force-exit tests/appointments.test.js tests/module1bPatientPortal.test.js tests/module1fGoogleCalendarSync.test.js tests/stage5fNotificationsAutomation.test.js tests/visits.test.js`):** **9/9 passed** across 2 suites + 3 standalone tests (`appointments`, `module1bPatientPortal`, `module1fGoogleCalendarSync`, `stage5fNotificationsAutomation`, `visits`).
- **Frontend (`node --test frontend/tests/appointmentsHelpers.test.mjs frontend/tests/module1bPatientPortal.test.mjs frontend/tests/module1fGoogleCalendarSync.test.mjs frontend/tests/stage5fNotificationsAutomation.test.mjs frontend/tests/visitsHelpers.test.mjs`):** **9/9 passed** across 2 suites + 3 standalone tests.
- **Production Build (`cd frontend && npm run build`):** Verified earlier in session (`vite build` succeeded cleanly in `33.60s`).

---

## 4. Live Google Calendar Integration Status

- **Code Status:** Implemented in `backend/src/services/googleCalendar.service.js` and `backend/src/routes/googleCalendar.routes.js` (OAuth URL + signed state, AES-256-GCM token encryption, token refresh, expired/revoked state tracking, PHI-free event payloads, `appointment_calendar_syncs` retry/deduplication).
- **Live Operational Status:** **NOT CONFIGURED / NOT LIVE.** In `backend/.env`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` are all unset (`false`), and `medlink_test` has `google_calendar_connections = 0` and `appointment_calendar_syncs = 0`.

---

## 5. Production Database Confirmation

- All SQL checks ran exclusively against `medlink_test` (`SELECT DATABASE() = 'medlink_test'`).
- Production `medlink` was **not** connected to, queried, or modified.

---

## 6. Recommended Focused Implementation Stages

1. **Stage 5A — Critical Appointment Security & Booking Integrity Remediation (Required First):**
   - Enforce `resolveReportFacilityScope` / `facilityIds` across all endpoints in `appointments.controller.js` / `appointments.service.js` and `getAppointmentsAnalytics` in `dashboard.service.js`.
   - Validate `facility_id`, `department_id`, `doctor_id`, `service_id`, and facility consistency in `bookPortalAppointment`.
   - Enforce `staff_schedules` and approved `hr_leave_requests` checks during both staff and portal booking/rescheduling.
2. **Stage 5B — Complete Online Portal Booking, Slot Discovery & Guidebook 5.4 Lifecycle:**
   - Extend `appointments.status` ENUM (`requested`, `pending_confirmation`, `confirmed`, `rescheduled`, `cancelled`, `checked_in`, `completed`, `no_show`) with validated transitions and audit trail.
   - Add portal slot-availability endpoint (doctors, specialties, departments, services, open slots) and patient postponement request workflow, plus `PatientPortalPage.jsx` UI integration.
   - Wire `googleCalendar.syncAppointmentToGoogle` into portal booking/cancellation/postponement and receptionist confirmation/rescheduling.
3. **Stage 5C — Dual Patient Reminders, Staff Notifications & Appointment Analytics:**
   - Implement two configurable pre-appointment patient reminders (e.g. 24h and 2h before `appointment_date` + `appointment_time`, deduplicated via `event_key`) and doctor/receptionist change notifications via `stage5fNotifications.service.js`.
   - Add waiting time, postponement, appointment type, and doctor availability metrics to `getAppointmentsAnalytics` and `AppointmentsAnalyticsPage.jsx`.
