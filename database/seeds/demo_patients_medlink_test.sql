-- MEDLINK — Demonstration Data for Friday Presentation (medlink_test ONLY)
-- Clearly identified realistic demonstration patients and Next-of-Kin emergency contacts.
-- Safe & idempotent via unique `patient_no` (`PAT-DEMO-0001..0003`).

INSERT INTO `patients`
  (`patient_no`, `full_name`, `sex`, `date_of_birth`, `national_id`, `phone`, `district`, `sector`, `cell`, `village`, `nationality_group`, `in_catchment_area`, `blood_group`, `allergies`, `chronic_diseases`, `qr_token`, `created_by`, `registered_facility_id`)
VALUES
  (
    'PAT-DEMO-0001',
    'Aline Mukamana',
    'F',
    '1991-04-12',
    '1199170012345001',
    '+250788100101',
    'Gasabo',
    'Remera',
    'Rukiri I',
    'Amahoro',
    'RWANDAN',
    1,
    'O+',
    'Penicillin [DEMO DATA]',
    'None reported [DEMO DATA]',
    'demo_qr_pat_0001_aline_mukamana',
    1,
    NULL
  ),
  (
    'PAT-DEMO-0002',
    'Jean Paul Ndayishimiye',
    'M',
    '1984-09-23',
    '1198480098765002',
    '+250788200202',
    'Kicukiro',
    'Niboye',
    'Nyabisindu',
    'Kabeza',
    'RWANDAN',
    1,
    'A+',
    'No known drug allergies [DEMO DATA]',
    'Hypertension (Stage 1) [DEMO DATA]',
    'demo_qr_pat_0002_jean_paul_ndayishimiye',
    1,
    NULL
  ),
  (
    'PAT-DEMO-0003',
    'Chantal Uwimana',
    'F',
    '2018-02-05',
    NULL,
    '+250788300303',
    'Nyarugenge',
    'Nyamirambo',
    'Mumena',
    'Ituze',
    'RWANDAN',
    1,
    'B+',
    'Sulfa drugs [DEMO DATA]',
    'Childhood Asthma [DEMO DATA]',
    'demo_qr_pat_0003_chantal_uwimana',
    1,
    NULL
  )
ON DUPLICATE KEY UPDATE
  `full_name` = VALUES(`full_name`);

INSERT INTO `patient_emergency_contacts`
  (`patient_id`, `full_name`, `relationship`, `phone`, `alt_phone`, `address`, `is_primary`, `notes`, `created_by`)
SELECT p.id, 'Emmanuel Habimana', 'Spouse', '+250788100199', NULL, 'Gasabo, Remera [DEMO DATA]', 1, 'Primary next-of-kin contact [DEMO DATA]', 1
FROM `patients` p
WHERE p.patient_no = 'PAT-DEMO-0001'
  AND NOT EXISTS (
    SELECT 1 FROM `patient_emergency_contacts` pec WHERE pec.patient_id = p.id
  );

INSERT INTO `patient_emergency_contacts`
  (`patient_id`, `full_name`, `relationship`, `phone`, `alt_phone`, `address`, `is_primary`, `notes`, `created_by`)
SELECT p.id, 'Marie Claire Mukarugwiza', 'Sister', '+250788200299', '+250722200299', 'Kicukiro, Niboye [DEMO DATA]', 1, 'Emergency contact [DEMO DATA]', 1
FROM `patients` p
WHERE p.patient_no = 'PAT-DEMO-0002'
  AND NOT EXISTS (
    SELECT 1 FROM `patient_emergency_contacts` pec WHERE pec.patient_id = p.id
  );

INSERT INTO `patient_emergency_contacts`
  (`patient_id`, `full_name`, `relationship`, `phone`, `alt_phone`, `address`, `is_primary`, `notes`, `created_by`)
SELECT p.id, 'Claudine Uwase', 'Mother', '+250788300303', NULL, 'Nyarugenge, Nyamirambo [DEMO DATA]', 1, 'Pediatric guardian / Next of Kin [DEMO DATA]', 1
FROM `patients` p
WHERE p.patient_no = 'PAT-DEMO-0003'
  AND NOT EXISTS (
    SELECT 1 FROM `patient_emergency_contacts` pec WHERE pec.patient_id = p.id
  );
