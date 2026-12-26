-- ============================================================================
-- MEDLINK Migration 038 — Stage 4A Financial Reporting Indexes
-- Target DB: medlink_test ONLY
-- Adds evidence-backed composite indexes for sargable facility + timestamp
-- queries on cashier_shifts and insurance_claims.
-- ============================================================================

ALTER TABLE cashier_shifts
  ADD INDEX IF NOT EXISTS idx_cs_facility_opened (facility_id, opened_at);

ALTER TABLE insurance_claims
  ADD INDEX IF NOT EXISTS idx_ic_facility_status_submitted (facility_id, status, submitted_at);
