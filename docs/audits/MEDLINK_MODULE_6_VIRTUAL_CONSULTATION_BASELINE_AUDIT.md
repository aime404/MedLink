# MEDLINK — Module 6 Baseline Audit: Virtual Consultation & E-Prescription

**Audit Date:** 2026-12-26  
**Scope:** Strictly read-only baseline audit against `MEDLINK GUIDEBOOK-1.pdf` (Module 6, pages 43–45).  
**Database Inspected:** `medlink_test` (`SELECT DATABASE() = 'medlink_test'`, read-only). Production `medlink` was **never** accessed, queried, or modified.  
**Files / Migrations / Git:** Zero source files modified, zero migrations executed, zero test data created, zero Git history changes.

---

## Final Decision

**B — VERIFIED WITH FOLLOW-UPS**

No critical security, clinical safety, or financial-integrity defects were found in MEDLINK's existing consultation, prescription, document, patient portal, or payment-gate foundations (`12/12` backend baseline tests and `11/11` frontend baseline tests passed). However, **Module 6 virtual consultation rooms, real-time audio/video/text chat, patient-portal document uploads, electronic prescription signing/QR sharing, and virtual consultation fee/visit linkage** are not yet implemented and require staged implementation.

---

## 1. Executive Summary

MEDLINK already has strong reusable clinical and financial infrastructure from Modules 1A–1F, 5A–5B, and Stages 1–9:
- **Consultations & EMR (`consultations.service.js`, `consultations.routes.js`):** Structured consultations (`draft`, `finalized`, `amended`, `expired`), ICD diagnoses, amendments, 24-hour expiration/reopening, clinical workspace (`getVisitClinicalWorkspace`) with prior visits, allergies, triage, and released lab/imaging results.
- **Prescriptions & Pharmacy (`consultations.service.js`, `pharmacy.service.js`, `pharmacy.routes.js`):** Prescription creation linked to `visit_id` + `consultation_id`, payment-gate enforcement (`assertOrderClearedForServiceTx`), partial/full dispensing, stock deduction, substitution, reversal, and pharmacist cancellation with reason.
- **Patient Portal & Online Booking (`patientPortal.service.js`, `patientPortal.routes.js`, `appointmentAvailability.service.js`):** Authenticated patient/guardian scope (`patient_portal_accounts`, `patient_guardians`), server-side slot discovery, booking, rescheduling, and dual reminders.
- **Documents & Consents (`patientDocuments.service.js`, `patientDocuments.routes.js`, `patient_consents`):** Secure document storage/download with confidentiality levels (`restricted`/`sealed` blocked on portal) and consent recording.

What is **missing** for Module 6 is the telehealth layer connecting them:
1. Virtual consultation modality/booking (`visits.visit_type` only has `'OPD','IPD','EMERGENCY'`; no configured virtual consultation service in `services`).
2. Real-time video, audio, waiting room, and text chat infrastructure (no WebRTC/SFU/WebSocket packages in `backend/package.json` or `frontend/package.json`).
3. Patient-initiated document upload from the Patient Portal (`POST /api/portal/...` has download only, no upload).
4. E-Prescription enhancements: unique `prescription_no`, prescriber digital authorization/signing, QR/shareable e-Rx copy, automated drug-allergy/interaction warnings, and patient-facing prescription notifications.

---

## 2. Guidebook Requirements Compliance Matrix

| Guidebook Requirement (Module 6) | Classification | Evidence & Gap Notes |
|---|---|---|
| **6.1 Virtual Consultation Booking & Access** | **PARTIAL / MISSING** | **PARTIAL:** Portal booking, doctor/dept/service/slot discovery, and staff/patient notifications exist (`patientPortal.service.js`, `appointmentAvailability.service.js`). **MISSING:** Virtual consultation modality flag, virtual consultation fee/service in `services`, `VIRTUAL` visit type or virtual indicator on `visits`, text chat, audio calls, live video calls, and patient document upload. |
| **6.2 Patient Assessment & Consultation** | **VERIFIED (EMR) / PARTIAL (Remote)** | **VERIFIED:** `getVisitClinicalWorkspace` exposes medical history, allergies, prior consultations, medications, diagnoses, and released lab/imaging results; doctors can record complaints, findings, assessment, diagnoses, treatment plan, follow-up instructions, lab/imaging orders, and referrals. **PARTIAL:** Patient cannot upload documents/results directly through the portal. |
| **6.3 E-Prescription Management** | **PARTIAL** | **VERIFIED:** `createPrescription` links to `visit_id` + `consultation_id` with `dose`, `frequency`, `duration_days`, `instructions`, `quantity`, `unit_price`; `pharmacy.service.js` supports partial/full dispense, substitution, stock updates, cancellation with reason, and billing/payment-gate integration. **MISSING:** Unique `prescription_no`, prescriber digital signature/authorization step, secure e-Rx copy + QR code, stock/allergy/interaction warnings at prescribe time, external pharmacy sharing, and patient Rx status notifications. |
| **6.4 Payment & Insurance** | **VERIFIED (Core) / MISSING (Virtual Fee)** | **VERIFIED:** Payment-before-service gates (`paymentGate.service.js`), multi-method payments (cash, MoMo, Airtel, bank, card), insurance co-pay/authorization, invoices/receipts, and emergency exceptions. **MISSING:** Configured virtual consultation service/tariff in `services` / `service_prices`. |
| **6.5 Follow-Up & Notifications** | **PARTIAL** | **VERIFIED:** Follow-up instructions in `consultations`, dual appointment reminders in `stage5fNotifications.service.js`. **MISSING:** Doctor-initiated virtual/in-person follow-up booking workflow from consultation, patient Rx issued/updated/ready/clarification notifications, and missed-appointment doctor alerts. |

---

## 3. Database & Architecture Assessment (`medlink_test`)

- **No WebRTC / Telehealth Tables or Packages:** `medlink_test` has no `virtual_consultations`, `telehealth_rooms`, `consultation_messages`, or `e_prescriptions` tables; `backend/package.json` and `frontend/package.json` contain no WebRTC, SFU, Socket.IO, or QR packages.
- **`visits.visit_type`:** Currently `enum('OPD','IPD','EMERGENCY')`. Supports adding `consultation_mode ENUM('in_person','virtual')` (cleaner and backward-compatible with existing `OPD` payment/billing rules!).
- **`prescriptions` Table:** Has `id`, `visit_id`, `consultation_id`, `drug_id`, `prescribed_by`, `dose`, `frequency`, `duration_days`, `instructions`, `quantity`, `dispensed_quantity`, `unit_price`, `status`, `payment_gate_status`, `status_reason`, `dispensed_by`, `dispensed_at`, `cancelled_by`, `cancelled_at`. Lacks `prescription_no`, `signed_by`, `signed_at`, `signature_hash`, `qr_token` (or verification token), and `route`/`strength` columns (currently strength is part of `drugs` catalog).
- **`services` Table:** No virtual consultation service exists yet (only `CT virtual bronchoscopy` imaging). Virtual consultation fees must be configured via `services` + `service_prices` (never invented).
- **Google Calendar (`googleCalendar.service.js`):** Verified for calendar synchronization only; does **not** provide video-call functionality.

---

## 4. Video & Audio Infrastructure Comparison

| Criterion | **LiveKit (Recommended)** | **Jitsi Meet (Self-Hosted / JaaS)** | **Raw WebRTC + Custom SFU (mediasoup)** |
|---|---|---|---|
| **Weak Internet Reliability** | **High** (Simulcast, adaptive bitrate, SVC, built-in TURN) | **Good** (Simulcast/VP8, heavier client bundle) | **High** if tuned, but requires building adaptive SFU/TURN orchestration |
| **Video / Audio Quality** | **Excellent** (Opus + VP8/VP9/AV1, low latency SFU) | **Good** | **Excellent** (requires manual tuning) |
| **Browser & Mobile Compat.** | **Excellent** (`livekit-client`, React components, iOS/Android SDKs) | **Good** (iframe API or heavy React SDK) | **Moderate** (manual ICE/SDP edge-case handling) |
| **Security & Access Control** | **Strong** (Node `livekit-server-sdk` mints short-lived, room-scoped JWTs after MEDLINK RBAC/consent/payment checks) | **Moderate** (JWT auth requires Prosody config; iframe UI harder to lock down) | **Strong** (custom, high engineering effort) |
| **PHI & Privacy** | **Strong** (self-hostable in hospital/region; no forced cloud recording; room names use opaque IDs) | **Moderate–Strong** (self-hostable; UI chrome can leak controls) | **Strong** (fully self-hosted) |
| **Multi-User Scalability** | **Excellent** (SFU natively supports 1:1 and group/interpreter/guardian calls) | **Good** | **Good** (high operational complexity) |
| **Cost & Ops Complexity** | **Low–Medium** (single Go binary + Redis, or LiveKit Cloud for dev) | **Medium–High** (4+ services: Prosody, Jicofo, JVB, Nginx) | **High** (custom signaling, TURN, media workers, reconnection) |
| **React + Node Integration** | **Seamless** (`livekit-server-sdk` in Node, `@livekit/components-react` in React) | **Moderate** (external iframe/script) | **High effort** |

### Recommended Architecture: **LiveKit SFU + MEDLINK Backend Room Authority**
- **Room Authority in MEDLINK:** MEDLINK creates `virtual_consultation_rooms` linked to `appointment_id` + `visit_id` + `consultation_id`.
- **Zero-Trust Token Issuance:** Backend issues short-lived LiveKit participant tokens (`canPublish`, `canSubscribe`, `roomJoin`) **only** after verifying: (1) authenticated user (`doctor` or `patient`/`guardian`), (2) `patient_consents` telehealth consent recorded, (3) `paymentGate.service.js` clearance (or emergency exception), and (4) facility/visit ownership.
- **Waiting Room & Doctor Admission:** Patient joins with `status = 'waiting'` (cannot publish media until doctor admits -> `in_session`); doctor controls admission, start/end timestamps, and room closure.
- **Chat & File Sharing:** In-session text chat persisted to `virtual_consultation_messages` (for auditability/EMR) and secure file sharing routed through `patientDocuments.service.js` (encrypted/scoped storage, never public URLs).
- **No Automatic Recording:** Recording disabled by default in room configuration.

---

## 5. Security, Privacy & Clinical Safeguards

- **Verified Existing Controls:** `resolveAuthorizedPatientScope` (Module 1B), `resolveAppointmentScope` (Module 5A), `assertConsultationClearedForServiceTx` & `assertOrderClearedForServiceTx` (Stage 8), `patientDocuments.service.js` confidentiality filtering, `consultations.service.js` finalization lock + amendment trail + 24-hour expiration.
- **Required for Module 6 Implementation:**
  - Time-limited, single-purpose room tokens (never static URLs).
  - Explicit patient telehealth consent recorded in `patient_consents` before room admission.
  - Waiting room isolation (patient cannot see/hear doctor or other patients before admission).
  - Connection drop/reconnection handling without losing draft consultation notes.
  - No automatic audio/video recording.
  - Signed e-Prescriptions must be immutable once authorized (amendment/cancellation requires documented reason).

---

## 6. Baseline Test & DB Verification Results

- **Backend Baseline Tests (`cd backend && node --test --test-force-exit tests/consultations.test.js tests/module1aPatientDocuments.test.js tests/module1bPatientPortal.test.js tests/module5aAppointmentFacilitySecurity.test.js tests/module5bOnlineBooking.test.js tests/stage8PaymentGates.test.js`):** **12/12 passed** across 2 suites + 4 standalone tests (`0` failures).
- **Frontend Baseline Tests (`node --test frontend/tests/consultationsHelpers.test.mjs frontend/tests/pharmacyHelpers.test.mjs frontend/tests/module1aPatientDocuments.test.mjs frontend/tests/module1bPatientPortal.test.mjs frontend/tests/module5bOnlineBooking.test.mjs frontend/tests/paymentGateHelpers.test.mjs`):** **11/11 passed** across 3 suites + 3 standalone tests (`0` failures).
- **Untested Requirements:** Virtual consultation booking, LiveKit/WebRTC rooms, waiting room/admission, in-call chat, portal document upload, e-Rx signing/QR generation, and Rx patient notifications remain unimplemented and untested.

---

## 7. Recommended Implementation Stages (Dependency Order)

1. **Module 6B — Virtual Consultation Foundation, Booking, Consent & Fee Integration:**
   - Add `consultation_mode` (`in_person` / `virtual`) to `appointments` & `visits`, configure/link virtual consultation service tariff, add telehealth consent check (`patient_consents`), and enable patient portal document upload (`patientPortal.routes.js` + `patientDocuments.service.js`).
2. **Module 6C — LiveKit Telehealth Rooms, Waiting Room, Chat & Doctor/Patient Call UI:**
   - Create `virtual_consultation_rooms` and `virtual_consultation_messages`, integrate `livekit-server-sdk` token minting (RBAC + consent + payment-gate enforced), waiting room/admission controls, camera/mic controls, persistent text chat, reconnection handling, start/end timestamps, and audit logs.
3. **Module 6D — E-Prescription Signing, QR Verification, Allergy/Stock Warnings & Rx Notifications:**
   - Add `prescription_no`, prescriber digital authorization/signing (`signed_by`, `signed_at`, `signature_hash`), QR/verification copy for patients & pharmacies, allergy/stock/interaction warnings at prescribe time, and Stage 5F notifications for Rx issuance/updates/dispensing/clarification and follow-up consultations.

---

## 8. Safety Confirmations

- Production `medlink` was **not** accessed or modified.
- `medlink_test` was inspected **read-only** (`SELECT DATABASE() = 'medlink_test'`).
- No source files, dependencies, database migrations, database records, or Git history were modified.
