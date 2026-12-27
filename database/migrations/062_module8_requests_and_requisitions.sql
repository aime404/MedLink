-- Migration 062: Module 8 — Internal Requests, Stock Fulfilment & Requisition/PO/GRN Extensions
-- Additive, idempotent migration for medlink_test ONLY

-- 1. Internal Departmental Supply Requests
CREATE TABLE IF NOT EXISTS internal_supply_requests (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_no VARCHAR(40) NOT NULL UNIQUE,
  facility_id INT NOT NULL,
  department_id INT NOT NULL,
  requested_by INT NOT NULL,
  status ENUM('draft', 'submitted', 'pending_approval', 'approved', 'partially_fulfilled', 'fulfilled', 'rejected', 'cancelled') NOT NULL DEFAULT 'draft',
  purpose VARCHAR(255) NOT NULL,
  required_date DATE NULL,
  comments TEXT NULL,
  approved_by INT NULL,
  approved_at DATETIME NULL,
  decision_reason VARCHAR(500) NULL,
  cancelled_by INT NULL,
  cancelled_at DATETIME NULL,
  cancel_reason VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_isr_fac_status (facility_id, status),
  INDEX idx_isr_dept_status (department_id, status),
  INDEX idx_isr_req_by (requested_by, status),
  CONSTRAINT fk_isr_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_isr_department FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_isr_requested_by FOREIGN KEY (requested_by) REFERENCES users (id),
  CONSTRAINT fk_isr_approved_by FOREIGN KEY (approved_by) REFERENCES users (id),
  CONSTRAINT fk_isr_cancelled_by FOREIGN KEY (cancelled_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Internal Supply Request Items
CREATE TABLE IF NOT EXISTS internal_supply_request_items (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT NOT NULL,
  item_category ENUM('medical_supply', 'medication', 'non_medical', 'equipment', 'other') NOT NULL DEFAULT 'medical_supply',
  consumable_item_id INT NULL,
  drug_id INT NULL,
  item_name VARCHAR(180) NOT NULL,
  unit_of_measure VARCHAR(32) NOT NULL DEFAULT 'unit',
  quantity_requested INT NOT NULL,
  quantity_issued INT NOT NULL DEFAULT 0,
  quantity_shortage INT NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  INDEX idx_isri_req (request_id),
  CONSTRAINT fk_isri_request FOREIGN KEY (request_id) REFERENCES internal_supply_requests (id),
  CONSTRAINT fk_isri_consumable FOREIGN KEY (consumable_item_id) REFERENCES consumable_items (id),
  CONSTRAINT fk_isri_drug FOREIGN KEY (drug_id) REFERENCES drugs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Storekeeper Stock Verification & Fulfilment Records
CREATE TABLE IF NOT EXISTS internal_supply_fulfillments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT NOT NULL,
  request_item_id BIGINT NOT NULL,
  facility_id INT NOT NULL,
  store_id INT NULL,
  available_qty INT NOT NULL DEFAULT 0,
  issued_qty INT NOT NULL DEFAULT 0,
  shortage_qty INT NOT NULL DEFAULT 0,
  stock_movement_id BIGINT NULL,
  notes VARCHAR(500) NULL,
  issued_by INT NOT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key VARCHAR(128) NULL,
  UNIQUE KEY uq_isf_idem (request_id, idempotency_key),
  INDEX idx_isf_req (request_id, issued_at),
  CONSTRAINT fk_isf_request FOREIGN KEY (request_id) REFERENCES internal_supply_requests (id),
  CONSTRAINT fk_isf_item FOREIGN KEY (request_item_id) REFERENCES internal_supply_request_items (id),
  CONSTRAINT fk_isf_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_isf_store FOREIGN KEY (store_id) REFERENCES stores (id),
  CONSTRAINT fk_isf_issued_by FOREIGN KEY (issued_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Request Lifecycle History
CREATE TABLE IF NOT EXISTS internal_request_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT NOT NULL,
  previous_status VARCHAR(32) NULL,
  new_status VARCHAR(32) NOT NULL,
  actor_user_id INT NOT NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ire_req (request_id, id),
  CONSTRAINT fk_ire_request FOREIGN KEY (request_id) REFERENCES internal_supply_requests (id),
  CONSTRAINT fk_ire_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Extend Existing Procurement Tables Safely
ALTER TABLE procurement_purchase_requests
  ADD COLUMN IF NOT EXISTS internal_request_id BIGINT NULL AFTER department_id,
  ADD COLUMN IF NOT EXISTS finance_review_status ENUM('not_required', 'pending', 'reviewed', 'budget_unavailable') NOT NULL DEFAULT 'pending' AFTER status,
  ADD COLUMN IF NOT EXISTS finance_reviewed_by INT NULL AFTER finance_review_status,
  ADD COLUMN IF NOT EXISTS finance_reviewed_at DATETIME NULL AFTER finance_reviewed_by,
  ADD COLUMN IF NOT EXISTS finance_review_notes VARCHAR(500) NULL AFTER finance_reviewed_at,
  ADD COLUMN IF NOT EXISTS procurement_review_status ENUM('not_required', 'pending', 'reviewed') NOT NULL DEFAULT 'pending' AFTER finance_review_notes,
  ADD COLUMN IF NOT EXISTS procurement_reviewed_by INT NULL AFTER procurement_review_status,
  ADD COLUMN IF NOT EXISTS procurement_reviewed_at DATETIME NULL AFTER procurement_reviewed_by,
  ADD COLUMN IF NOT EXISTS procurement_review_notes VARCHAR(500) NULL AFTER procurement_reviewed_at,
  ADD COLUMN IF NOT EXISTS required_delivery_date DATE NULL AFTER justification;

ALTER TABLE procurement_purchase_orders
  ADD COLUMN IF NOT EXISTS prepared_by INT NULL AFTER created_by,
  ADD COLUMN IF NOT EXISTS reviewed_by INT NULL AFTER prepared_by,
  ADD COLUMN IF NOT EXISTS reviewed_at DATETIME NULL AFTER reviewed_by,
  ADD COLUMN IF NOT EXISTS tax_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00 AFTER total_amount,
  ADD COLUMN IF NOT EXISTS delivery_terms VARCHAR(255) NULL AFTER payment_terms,
  ADD COLUMN IF NOT EXISTS supplier_status ENUM('not_sent', 'sent', 'confirmed', 'delayed') NOT NULL DEFAULT 'not_sent' AFTER status,
  ADD COLUMN IF NOT EXISTS sent_to_supplier_at DATETIME NULL AFTER supplier_status,
  ADD COLUMN IF NOT EXISTS supplier_confirmed_at DATETIME NULL AFTER sent_to_supplier_at,
  ADD COLUMN IF NOT EXISTS supplier_notes VARCHAR(500) NULL AFTER supplier_confirmed_at;

ALTER TABLE procurement_grn_items
  ADD COLUMN IF NOT EXISTS rejected_qty INT NOT NULL DEFAULT 0 AFTER quantity_received,
  ADD COLUMN IF NOT EXISTS condition_status ENUM('good', 'damaged', 'partial', 'rejected') NOT NULL DEFAULT 'good' AFTER rejected_qty,
  ADD COLUMN IF NOT EXISTS discrepancy_notes VARCHAR(500) NULL AFTER condition_status;

-- 6. Permissions for Module 8
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('requests.view', 'View Internal Supply Requests', 'Procurement', 'View departmental internal supply requests and dashboard', 'requests', 'request', 'view', 'facility'),
  ('requests.create', 'Create Internal Supply Requests', 'Procurement', 'Create and submit departmental internal supply requests', 'requests', 'request', 'create', 'facility'),
  ('requests.approve', 'Approve Internal Supply Requests', 'Procurement', 'Approve or reject internal supply requests', 'requests', 'request', 'approve', 'facility'),
  ('requests.fulfill', 'Fulfill Internal Supply Requests', 'Procurement', 'Check stock and issue supplies for approved requests', 'requests', 'request', 'fulfill', 'facility'),
  ('requisitions.finance_review', 'Finance Budget Review on Requisitions', 'Procurement', 'Record finance budget review on purchase requisitions', 'requisitions', 'requisition', 'review', 'facility'),
  ('requisitions.procurement_review', 'Procurement Review on Requisitions', 'Procurement', 'Record procurement technical review on purchase requisitions', 'requisitions', 'requisition', 'review', 'facility'),
  ('requisitions.approve', 'Managing Director Approve Requisitions & POs', 'Procurement', 'Authorize purchase requisitions and purchase orders', 'requisitions', 'requisition', 'approve', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requests.view'
WHERE r.name IN ('department_head', 'clinical_director', 'managing_director', 'director_of_finance', 'inventory_manager', 'main_storekeeper', 'clinical_storekeeper', 'procurement_officer', 'nurse', 'doctor');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requests.create'
WHERE r.name IN ('department_head', 'nurse', 'doctor', 'clinical_director', 'inventory_manager', 'main_storekeeper', 'clinical_storekeeper');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requests.approve'
WHERE r.name IN ('department_head', 'clinical_director', 'managing_director');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requests.fulfill'
WHERE r.name IN ('inventory_manager', 'main_storekeeper', 'clinical_storekeeper');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requisitions.finance_review'
WHERE r.name IN ('director_of_finance', 'finance_manager');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requisitions.procurement_review'
WHERE r.name IN ('procurement_officer');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'requisitions.approve'
WHERE r.name IN ('managing_director');
