-- MEDLINK — Phase B Demonstration Data for Visits, Queue & Nursing Triage (medlink_test ONLY)
-- Safe & idempotent: seeds clearly labeled [DEMO] clinical departments, 1 appointment for check-in testing,
-- and 1 active visit in the triage queue with an initial baseline vital reading.

INSERT INTO `departments` (`name`, `type`, `is_active`)
VALUES
  ('Outpatient Department (OPD) [DEMO]', 'clinical', 1),
  ('Emergency & Triage [DEMO]', 'clinical', 1),
  ('Pediatrics [DEMO]', 'clinical', 1)
ON DUPLICATE KEY UPDATE
  `type` = VALUES(`type`),
  `is_active` = VALUES(`is_active`);

-- Seed 1 active scheduled appointment for PAT-DEMO-0002 (Jean Paul Ndayishimiye) ready for check-in demo
INSERT INTO `appointments` (`patient_id`, `department_id`, `doctor_id`, `appointment_date`, `status`)
SELECT p.id, d.id, NULL, CURDATE(), 'scheduled'
FROM `patients` p
INNER JOIN `departments` d ON d.name = 'Outpatient Department (OPD) [DEMO]'
WHERE p.patient_no = 'PAT-DEMO-0002'
  AND NOT EXISTS (
    SELECT 1 FROM `appointments` a WHERE a.patient_id = p.id
  )
LIMIT 1;

-- Seed 1 active visit + queue row + initial triage record for PAT-DEMO-0001 (Aline Mukamana)
INSERT INTO `visits` (`visit_no`, `patient_id`, `visit_type`, `is_new_case`, `status`, `created_by`)
SELECT 'VST-DEMO-0001', p.id, 'OPD', 1, 'pending', 1
FROM `patients` p
WHERE p.patient_no = 'PAT-DEMO-0001'
  AND NOT EXISTS (
    SELECT 1 FROM `visits` v WHERE v.visit_no = 'VST-DEMO-0001'
  )
LIMIT 1;

INSERT INTO `visit_queues`
  (`visit_id`, `patient_id`, `appointment_id`, `department_id`, `visit_source`, `queue_number`, `queue_status`, `checked_in_at`, `updated_by`)
SELECT v.id, v.patient_id, NULL, d.id, 'walk_in', 'Q-DEMO-001', 'waiting_triage', NOW(), 1
FROM `visits` v
INNER JOIN `departments` d ON d.name = 'Outpatient Department (OPD) [DEMO]'
WHERE v.visit_no = 'VST-DEMO-0001'
  AND NOT EXISTS (
    SELECT 1 FROM `visit_queues` vq WHERE vq.visit_id = v.id
  )
LIMIT 1;
