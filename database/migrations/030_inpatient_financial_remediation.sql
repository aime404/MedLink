-- MEDLINK Migration 030: Inpatient Financial Remediation, Line Allocations & Emergency Follow-up
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)

-- 1. Facility financial configuration for admission deposits & bed transfer fees
ALTER TABLE facilities
  ADD COLUMN IF NOT EXISTS admission_deposit_days INT NULL DEFAULT NULL AFTER operating_hours,
  ADD COLUMN IF NOT EXISTS admission_deposit_service_id INT NULL DEFAULT NULL AFTER admission_deposit_days,
  ADD COLUMN IF NOT EXISTS bed_transfer_service_id INT NULL DEFAULT NULL AFTER admission_deposit_service_id;

-- 2. Admission financial clearance & deposit linkage
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS deposit_required_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER daily_bed_rate,
  ADD COLUMN IF NOT EXISTS deposit_cleared_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER deposit_required_amount,
  ADD COLUMN IF NOT EXISTS deposit_id INT NULL AFTER deposit_cleared_amount,
  ADD COLUMN IF NOT EXISTS payment_gate_status ENUM('awaiting_payment','partially_paid','payment_confirmed','insurance_authorized','released_for_service','emergency_exception','blocked') NOT NULL DEFAULT 'awaiting_payment' AFTER discharge_financial_status,
  ADD COLUMN IF NOT EXISTS gate_cleared_by INT NULL AFTER payment_gate_status,
  ADD COLUMN IF NOT EXISTS gate_cleared_at DATETIME NULL AFTER gate_cleared_by,
  ADD COLUMN IF NOT EXISTS gate_notes VARCHAR(255) NULL AFTER gate_cleared_at;

-- 3. Bed transfer financial clearance & zero-charge tracking
ALTER TABLE bed_transfers
  ADD COLUMN IF NOT EXISTS charge_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER transfer_reason,
  ADD COLUMN IF NOT EXISTS zero_charge_reason VARCHAR(255) NULL AFTER charge_amount,
  ADD COLUMN IF NOT EXISTS invoice_item_id INT NULL AFTER zero_charge_reason,
  ADD COLUMN IF NOT EXISTS payment_gate_status ENUM('awaiting_payment','partially_paid','payment_confirmed','insurance_authorized','released_for_service','emergency_exception','zero_charge_cleared') NOT NULL DEFAULT 'zero_charge_cleared' AFTER invoice_item_id,
  ADD COLUMN IF NOT EXISTS gate_cleared_by INT NULL AFTER payment_gate_status,
  ADD COLUMN IF NOT EXISTS gate_cleared_at DATETIME NULL AFTER gate_cleared_by,
  ADD COLUMN IF NOT EXISTS gate_notes VARCHAR(255) NULL AFTER gate_cleared_at;

-- 4. MAR dispensation/payment linkage & idempotency
ALTER TABLE medication_administrations
  ADD COLUMN IF NOT EXISTS dispensation_id INT NULL AFTER prescription_id,
  ADD COLUMN IF NOT EXISTS payment_gate_status ENUM('not_required','payment_confirmed','insurance_authorized','released_for_service','emergency_exception') NOT NULL DEFAULT 'not_required' AFTER administration_status,
  ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(64) NULL AFTER notes;

ALTER TABLE medication_administrations
  ADD UNIQUE INDEX IF NOT EXISTS uq_mar_client_request_id (client_request_id),
  ADD INDEX IF NOT EXISTS idx_mar_rx_status (prescription_id, administration_status);

-- 5. Allow bed_transfer billing events
ALTER TABLE billing_events
  MODIFY COLUMN source_type ENUM('dispensation','service_order','consultation','admission_bed','bed_transfer','nursing_procedure','registration','manual_service') NOT NULL;

-- 6. Explicit grouped-invoice payment-to-item allocation table
CREATE TABLE IF NOT EXISTS invoice_item_payment_allocations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  payment_id INT NOT NULL,
  invoice_item_id INT NOT NULL,
  allocated_amount DECIMAL(12,2) NOT NULL,
  status ENUM('active','reversed','refunded') NOT NULL DEFAULT 'active',
  allocated_by INT NULL,
  allocated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reversed_by INT NULL,
  reversed_at DATETIME NULL,
  reversal_reason VARCHAR(255) NULL,
  INDEX idx_iipa_item_status (invoice_item_id, status),
  INDEX idx_iipa_payment_status (payment_id, status),
  INDEX idx_iipa_invoice_status (invoice_id, status),
  CONSTRAINT fk_iipa_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id),
  CONSTRAINT fk_iipa_payment FOREIGN KEY (payment_id) REFERENCES payments(id),
  CONSTRAINT fk_iipa_item FOREIGN KEY (invoice_item_id) REFERENCES invoice_items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 7. Emergency financial follow-up tracking
CREATE TABLE IF NOT EXISTS emergency_financial_followups (
  id INT AUTO_INCREMENT PRIMARY KEY,
  visit_id INT NOT NULL,
  patient_id INT NOT NULL,
  scope_type ENUM('visit','service_order','prescription','admission','bed_transfer','mar') NOT NULL DEFAULT 'visit',
  source_id BIGINT NULL,
  authorized_by INT NOT NULL,
  authorized_at DATETIME NOT NULL,
  reason VARCHAR(255) NOT NULL,
  affected_services_json TEXT NULL,
  followup_status ENUM('pending_followup','invoiced','settled','waived') NOT NULL DEFAULT 'pending_followup',
  resolved_by INT NULL,
  resolved_at DATETIME NULL,
  resolution_notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_eff_visit (visit_id),
  INDEX idx_eff_status (followup_status),
  CONSTRAINT fk_eff_visit FOREIGN KEY (visit_id) REFERENCES visits(id),
  CONSTRAINT fk_eff_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_eff_auth_user FOREIGN KEY (authorized_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
