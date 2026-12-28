-- Stage P10: Pharmacy Completeness & Clinical Supply Controls (M02-R03, M02-R04, M02-R05, M02-R06, M13-R02)
-- Target DB: medlink_test ONLY

ALTER TABLE drugs
  ADD COLUMN IF NOT EXISTS is_controlled TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS requires_prescription TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS generic_name VARCHAR(150) NULL,
  ADD COLUMN IF NOT EXISTS dosage_form VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS strength VARCHAR(64) NULL,
  ADD COLUMN IF NOT EXISTS max_stock_level INT(11) NULL,
  ADD COLUMN IF NOT EXISTS reorder_qty INT(11) NULL;

ALTER TABLE invoices
  MODIFY COLUMN visit_id INT(11) NULL;

CREATE TABLE IF NOT EXISTS drug_batches (
  id INT(11) NOT NULL AUTO_INCREMENT,
  drug_id INT(11) NOT NULL,
  facility_id INT(11) NULL,
  store_id INT(11) NULL,
  batch_number VARCHAR(64) NOT NULL,
  manufacturing_date DATE NULL,
  expiry_date DATE NOT NULL,
  supplier_vendor_id INT(11) NULL,
  unit_cost DECIMAL(12,2) NULL,
  received_qty INT(11) NOT NULL DEFAULT 0,
  remaining_qty INT(11) NOT NULL DEFAULT 0,
  reserved_qty INT(11) NOT NULL DEFAULT 0,
  status ENUM('active','quarantined','recalled','expired','depleted') NOT NULL DEFAULT 'active',
  quarantine_reason VARCHAR(255) NULL,
  created_by INT(11) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_db_drug_fefo (drug_id, status, expiry_date, id),
  KEY idx_db_fac (facility_id, store_id),
  CONSTRAINT fk_db_drug FOREIGN KEY (drug_id) REFERENCES drugs (id),
  CONSTRAINT fk_db_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_db_store FOREIGN KEY (store_id) REFERENCES stores (id),
  CONSTRAINT fk_db_vendor FOREIGN KEY (supplier_vendor_id) REFERENCES ap_vendors (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS prescription_dispensation_batches (
  id INT(11) NOT NULL AUTO_INCREMENT,
  dispensation_id INT(11) NOT NULL,
  batch_id INT(11) NOT NULL,
  batch_number VARCHAR(64) NOT NULL,
  expiry_date DATE NULL,
  quantity_deducted INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pdb_disp (dispensation_id),
  KEY idx_pdb_batch (batch_id),
  CONSTRAINT fk_pdb_disp FOREIGN KEY (dispensation_id) REFERENCES prescription_dispensations (id),
  CONSTRAINT fk_pdb_batch FOREIGN KEY (batch_id) REFERENCES drug_batches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS controlled_drug_logs (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NULL,
  drug_id INT(11) NOT NULL,
  batch_id INT(11) NULL,
  dispensation_id INT(11) NULL,
  pos_sale_id INT(11) NULL,
  action_type ENUM('dispense','pos_sale','restock','adjustment','disposal','return') NOT NULL,
  quantity_delta INT(11) NOT NULL,
  balance_after INT(11) NOT NULL,
  patient_id INT(11) NULL,
  performed_by INT(11) NOT NULL,
  witnessed_by INT(11) NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cdl_drug (drug_id, created_at),
  KEY idx_cdl_fac (facility_id, created_at),
  CONSTRAINT fk_cdl_drug FOREIGN KEY (drug_id) REFERENCES drugs (id),
  CONSTRAINT fk_cdl_batch FOREIGN KEY (batch_id) REFERENCES drug_batches (id),
  CONSTRAINT fk_cdl_perf FOREIGN KEY (performed_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS drug_recalls (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NULL,
  drug_id INT(11) NOT NULL,
  batch_id INT(11) NULL,
  batch_number VARCHAR(64) NULL,
  recall_type ENUM('manufacturer_recall','expired_disposal','damaged','patient_return','quarantine') NOT NULL,
  quantity INT(11) NOT NULL DEFAULT 0,
  reason VARCHAR(255) NOT NULL,
  status ENUM('open','quarantined','returned_to_stock','disposed','closed') NOT NULL DEFAULT 'quarantined',
  reported_by INT(11) NOT NULL,
  verified_by INT(11) NULL,
  verified_at DATETIME NULL,
  disposal_notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_dr_drug (drug_id, status),
  KEY idx_dr_fac (facility_id, status),
  CONSTRAINT fk_dr_drug FOREIGN KEY (drug_id) REFERENCES drugs (id),
  CONSTRAINT fk_dr_batch FOREIGN KEY (batch_id) REFERENCES drug_batches (id),
  CONSTRAINT fk_dr_rep FOREIGN KEY (reported_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pharmacy_pos_sales (
  id INT(11) NOT NULL AUTO_INCREMENT,
  sale_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  patient_id INT(11) NULL,
  customer_name VARCHAR(150) NULL,
  customer_phone VARCHAR(40) NULL,
  invoice_id INT(11) NOT NULL,
  payment_id INT(11) NULL,
  subtotal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
  status ENUM('pending_payment','paid','partially_refunded','refunded','cancelled') NOT NULL DEFAULT 'paid',
  client_request_id VARCHAR(64) NULL,
  cashier_user_id INT(11) NOT NULL,
  returned_by INT(11) NULL,
  returned_at DATETIME NULL,
  return_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pos_sale_no (sale_no),
  UNIQUE KEY uq_pos_client_req (facility_id, client_request_id),
  KEY idx_pos_fac (facility_id, created_at),
  CONSTRAINT fk_pos_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_pos_inv FOREIGN KEY (invoice_id) REFERENCES invoices (id),
  CONSTRAINT fk_pos_cashier FOREIGN KEY (cashier_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS pharmacy_pos_sale_items (
  id INT(11) NOT NULL AUTO_INCREMENT,
  pos_sale_id INT(11) NOT NULL,
  drug_id INT(11) NOT NULL,
  batch_id INT(11) NULL,
  batch_number VARCHAR(64) NULL,
  quantity INT(11) NOT NULL,
  unit_price DECIMAL(12,2) NOT NULL,
  line_total DECIMAL(12,2) NOT NULL,
  returned_qty INT(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_psi_sale (pos_sale_id),
  CONSTRAINT fk_psi_sale FOREIGN KEY (pos_sale_id) REFERENCES pharmacy_pos_sales (id),
  CONSTRAINT fk_psi_drug FOREIGN KEY (drug_id) REFERENCES drugs (id),
  CONSTRAINT fk_psi_batch FOREIGN KEY (batch_id) REFERENCES drug_batches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS stock_transfers (
  id INT(11) NOT NULL AUTO_INCREMENT,
  transfer_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  from_store_id INT(11) NOT NULL,
  to_store_id INT(11) NOT NULL,
  to_department_id INT(11) NULL,
  status ENUM('requested','approved','dispatched','partially_received','received','cancelled') NOT NULL DEFAULT 'requested',
  notes VARCHAR(255) NULL,
  requested_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  dispatched_by INT(11) NULL,
  dispatched_at DATETIME NULL,
  received_by INT(11) NULL,
  received_at DATETIME NULL,
  cancelled_by INT(11) NULL,
  cancelled_at DATETIME NULL,
  cancellation_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_st_no (transfer_no),
  KEY idx_st_fac (facility_id, status),
  CONSTRAINT fk_st_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_st_from FOREIGN KEY (from_store_id) REFERENCES stores (id),
  CONSTRAINT fk_st_to FOREIGN KEY (to_store_id) REFERENCES stores (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id INT(11) NOT NULL AUTO_INCREMENT,
  transfer_id INT(11) NOT NULL,
  item_category ENUM('drug','consumable') NOT NULL DEFAULT 'drug',
  drug_id INT(11) NULL,
  consumable_item_id INT(11) NULL,
  batch_id INT(11) NULL,
  batch_number VARCHAR(64) NULL,
  expiry_date DATE NULL,
  requested_qty INT(11) NOT NULL,
  dispatched_qty INT(11) NOT NULL DEFAULT 0,
  received_qty INT(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_sti_transfer (transfer_id),
  CONSTRAINT fk_sti_transfer FOREIGN KEY (transfer_id) REFERENCES stock_transfers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS auto_reorder_proposals (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NOT NULL,
  item_category ENUM('drug','consumable') NOT NULL DEFAULT 'drug',
  drug_id INT(11) NULL,
  consumable_item_id INT(11) NULL,
  current_stock INT(11) NOT NULL DEFAULT 0,
  reorder_level INT(11) NOT NULL DEFAULT 10,
  suggested_qty INT(11) NOT NULL DEFAULT 0,
  status ENUM('pending','approved_to_pr','dismissed') NOT NULL DEFAULT 'pending',
  pr_id INT(11) NULL,
  generated_by INT(11) NOT NULL,
  reviewed_by INT(11) NULL,
  reviewed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_arp_fac (facility_id, status),
  CONSTRAINT fk_arp_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Backfill existing drug stock into drug_batches if no batch exists yet for that drug
INSERT INTO drug_batches (drug_id, facility_id, batch_number, expiry_date, unit_cost, received_qty, remaining_qty, status)
SELECT d.id,
       (SELECT id FROM facilities ORDER BY id ASC LIMIT 1),
       COALESCE(NULLIF(TRIM(d.batch_number), ''), CONCAT('INIT-', d.id)),
       COALESCE(d.expiry_date, DATE_ADD(CURDATE(), INTERVAL 365 DAY)),
       d.unit_cost,
       GREATEST(0, COALESCE(d.stock_qty, 0)),
       GREATEST(0, COALESCE(d.stock_qty, 0)),
       CASE
         WHEN d.expiry_date IS NOT NULL AND d.expiry_date < CURDATE() THEN 'expired'
         WHEN COALESCE(d.stock_qty, 0) <= 0 THEN 'depleted'
         ELSE 'active'
       END
FROM drugs d
WHERE NOT EXISTS (SELECT 1 FROM drug_batches b WHERE b.drug_id = d.id);
