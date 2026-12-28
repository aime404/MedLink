-- Stage P7: MTN MoMo Code payment method & configurable per-service payment authorization policies

ALTER TABLE payments
  MODIFY COLUMN method ENUM('cash','momo','mtn_momo_code','airtel','card','bank','insurance') NOT NULL;

CREATE TABLE IF NOT EXISTS payment_authorization_policies (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NULL,
  service_type VARCHAR(50) NULL,
  service_id INT NULL,
  payer_type ENUM('self_pay','insurance','institutional_sponsor','approved_credit') NULL,
  required_deposit_percent DECIMAL(5,2) NOT NULL DEFAULT 100.00,
  allow_partial_release TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_pap_lookup (is_active, facility_id, service_type, service_id, payer_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
