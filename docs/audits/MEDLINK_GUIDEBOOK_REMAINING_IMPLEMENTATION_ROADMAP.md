# MEDLINK — GUIDEBOOK REMAINING IMPLEMENTATION ROADMAP (STAGE P9)

**Audit Date:** 2026-12-28  
**Based On:** `docs/audits/MEDLINK_GUIDEBOOK_MASTER_COMPLIANCE_MATRIX.md` & `docs/audits/MEDLINK_GUIDEBOOK_MODULE_SCORECARD.md`  
**Scope:** Prioritized roadmap covering remaining open items after Stage P11 (`11` PARTIAL, `12` MISSING, and `2` CONFIGURATION REQUIRED = `25` open items out of `73`).

---

## Roadmap Priority Tiers

### Phase A — P1 Core Clinical, Regulatory & Pharmacy Completion (Immediate Next Stages)
1. ~~**Stage P10 — Pharmacy Completeness & Clinical Supply Controls (Module 2 & Module 13)**~~ — **COMPLETED (2026-12-28)** (`M02-R03`, `M02-R04`, `M02-R05`, `M02-R06`, `M13-R02` now `VERIFIED`).
2. ~~**Stage P11 — Official MINISANTE HMIS Reporting & Clinical Gaps (Module 23.4, Module 1, Module 6)**~~ — **COMPLETED (2026-12-28)** (`M01-R09`, `M01-R13`, `M01-R15`, `M06-R02` now `VERIFIED`; `M23-R02` internal HMIS foundation verified, external MOH API `CONFIGURATION REQUIRED`).
3. **Stage P12 — Blood Bank Management (Module 3)**
   - **Matrix IDs:** `M03-R01`, `M03-R02`, `M03-R03`, `M03-R04`
   - **Deliverables:** Build complete Blood Bank module utilizing already-seeded `bloodbank.view`, `bloodbank.manage`, `bloodbank.approve` permissions and `blood_bank_staff` role: donor registry, collection/QR/quarantine, ABO/Rh grouping, infectious disease screening, component stock, cross-matching, release gate, transfusion monitoring & adverse reaction tracking.
4. **Stage P13 — External Statutory & Payment Integrations (Module 16.4 & Configuration)**
   - **Matrix IDs:** `M16-R02`, `M05-R02`, `M07-R03`
   - **Deliverables:** Production Google OAuth consent verification & live SMTP/SMS provider configuration; RRA EBM tax invoice signing adapter; NIDA KYC lookup; live MTN MoMo / Airtel Money / RSSB / MINISANTE adapters as hospital credentials are provisioned.

### Phase B — P2 Operational ERP, Portal & Governance Completion
5. **Stage P14 — Customer Feedback & Patient Portal Billing Self-Service (Module 19 & Module 18.2)**
   - **Matrix IDs:** `M19-R01`, `M18-R02`
   - **Deliverables:** `customer_feedback` module (`Excellent`/`Good`/`Poor` with mandatory reason + evidence on `Poor`, routing & resolution workflow for `customer_care_officer`); patient-facing invoice/claim status & billing inquiry submission in `PatientPortalPage.jsx`.
6. **Stage P15 — Procurement Tendering/Contracts, HR Tasks/Recruitment & Budgets (Module 10, 11, 12)**
   - **Matrix IDs:** `M12-R02`, `M10-R03`, `M11-R02`
   - **Deliverables:** RFQ & Tender management, bid evaluation committee scoring, award objection window & supplier contracts; HR Task Management, recruitment pipeline, disciplinary/grievances & exit checklists; `department_budgets` & budget-vs-actual variance reporting.
7. **Stage P16 — Enterprise Archive, Asset Handover/QR, Fleet Dispatch & Notification Channels (Module 4, 14, 15, 20, 21, 22, 23)**
   - **Matrix IDs:** `M15-R02`, `M14-R02`, `M04-R02`, `M20-R02`, `M21-R02`, `M22-R01`, `M23-R01`
   - **Deliverables:** Non-clinical enterprise document archive with version control; QR/barcode asset & specimen tagging, asset custody handover forms & preventive maintenance jobs; ambulance fleet & dispatch tracking; quiet hours + WhatsApp/push notification adapters; native `.xlsx` report export; wire or retire unused `approval_workflows` tables.

### Phase C — P3 Advanced Technologies, IoT Hardware & AI (Future / Hardware-Gated)
8. **Stage P17 — Intelligent Care Situation Room (ICSR), Biometric Attendance IoT & Advanced Tech (Module 10.10, 17, 20)**
   - **Matrix IDs:** `M17-R01`, `M17-R02`, `M10-R04`, `M20-R01`
   - **Deliverables:** Multilingual AI Assistant (Kinyarwanda/EN/FR, voice STT/TTS); predictive/prescriptive analytics; 26-parameter hospital environmental IoT ingestion; AI camera behavior/queue/intrusion analytics; smart-card/facial-recognition attendance hardware connectors; OCR, GIS disease mapping, and VR/AR training/visualization modules.

---

## Recommended Immediate Next Stage
**Recommended Next Stage:** **Stage P12 — Blood Bank Management** (`M03-R01`–`M03-R04`), followed by **Stage P13 — External Statutory & Payment Integrations** (`M16-R02`, `M05-R02`, `M07-R03`).
