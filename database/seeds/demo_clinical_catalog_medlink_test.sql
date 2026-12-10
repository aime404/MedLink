-- MEDLINK — Phase C Demonstration Clinical Catalog (medlink_test ONLY)
-- Clearly labeled [DEMO DATA]. Note: diagnoses.icd11_code is intentionally left NULL
-- because verified official ICD-11 facility diagnosis catalogs are not yet imported.

INSERT INTO `diagnoses` (`name`, `category`, `icd11_code`, `hmis_group`, `is_active`)
SELECT 'Acute Upper Respiratory Tract Infection [DEMO DATA]', 'Infectious', NULL, 'ARI [DEMO]', 1
WHERE NOT EXISTS (
  SELECT 1 FROM `diagnoses` WHERE `name` = 'Acute Upper Respiratory Tract Infection [DEMO DATA]'
);

INSERT INTO `diagnoses` (`name`, `category`, `icd11_code`, `hmis_group`, `is_active`)
SELECT 'Uncomplicated Malaria [DEMO DATA]', 'Parasitic', NULL, 'Malaria [DEMO]', 1
WHERE NOT EXISTS (
  SELECT 1 FROM `diagnoses` WHERE `name` = 'Uncomplicated Malaria [DEMO DATA]'
);

INSERT INTO `diagnoses` (`name`, `category`, `icd11_code`, `hmis_group`, `is_active`)
SELECT 'Essential Hypertension [DEMO DATA]', 'Cardiovascular', NULL, 'NCD / Hypertension [DEMO]', 1
WHERE NOT EXISTS (
  SELECT 1 FROM `diagnoses` WHERE `name` = 'Essential Hypertension [DEMO DATA]'
);

INSERT INTO `diagnoses` (`name`, `category`, `icd11_code`, `hmis_group`, `is_active`)
SELECT 'Acute Gastritis [DEMO DATA]', 'Digestive', NULL, 'GI Disorders [DEMO]', 1
WHERE NOT EXISTS (
  SELECT 1 FROM `diagnoses` WHERE `name` = 'Acute Gastritis [DEMO DATA]'
);

INSERT INTO `drugs` (`code`, `name`, `unit`, `unit_price`, `stock_qty`)
VALUES
  ('DEMO-PARA-500', 'Paracetamol 500mg Tablet [DEMO DATA]', 'Tablet', 100.00, 500),
  ('DEMO-AMOX-500', 'Amoxicillin 500mg Capsule [DEMO DATA]', 'Capsule', 250.00, 300),
  ('DEMO-ALUM-20', 'Artemether-Lumefantrine 20/120mg [DEMO DATA]', 'Course', 1500.00, 120),
  ('DEMO-AMLO-5', 'Amlodipine 5mg Tablet [DEMO DATA]', 'Tablet', 300.00, 200)
ON DUPLICATE KEY UPDATE
  `name` = VALUES(`name`);

INSERT INTO `services` (`rhic_code`, `ichi_code`, `speciality`, `name`, `service_type`)
VALUES
  ('DEMO-LAB-FBC', NULL, 'Hematology', 'Full Blood Count (FBC) [DEMO DATA]', 'lab'),
  ('DEMO-LAB-MAL', NULL, 'Parasitology', 'Malaria Rapid Diagnostic Test / Smear [DEMO DATA]', 'lab'),
  ('DEMO-LAB-UA', NULL, 'Clinical Pathology', 'Urinalysis Complete [DEMO DATA]', 'lab'),
  ('DEMO-IMG-CXR', NULL, 'Radiology', 'Chest X-Ray (PA View) [DEMO DATA]', 'imaging'),
  ('DEMO-IMG-US', NULL, 'Radiology', 'Abdominal Ultrasound [DEMO DATA]', 'imaging'),
  ('DEMO-PROC-WOUND', NULL, 'Nursing', 'Sterile Wound Dressing [DEMO DATA]', 'procedure')
ON DUPLICATE KEY UPDATE
  `name` = VALUES(`name`);
