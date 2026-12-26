-- Migration 055: Module 5B — Online Appointment Booking Lifecycle, Slot Lock & Reminder Policies
-- Additive, backward-compatible migration for medlink_test

-- 1. Expand appointments.status ENUM to include Guidebook 5.4 statuses while preserving all existing statuses
ALTER TABLE appointments
  MODIFY COLUMN status ENUM(
    'requested',
    'pending_confirmation',
    'scheduled',
    'confirmed',
    'rescheduled',
    'checked_in',
    'completed',
    'cancelled',
    'no_show'
  ) NOT NULL DEFAULT 'scheduled';

-- 2. Add postponement / rescheduling & booking source columns + active doctor slot uniqueness guard
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS booking_source ENUM('staff', 'patient_portal') NOT NULL DEFAULT 'staff' AFTER notes,
  ADD COLUMN IF NOT EXISTS reschedule_requested_date DATE NULL AFTER cancellation_reason,
  ADD COLUMN IF NOT EXISTS reschedule_requested_time TIME NULL AFTER reschedule_requested_date,
  ADD COLUMN IF NOT EXISTS reschedule_reason VARCHAR(255) NULL AFTER reschedule_requested_time,
  ADD COLUMN IF NOT EXISTS previous_appointment_date DATE NULL AFTER reschedule_reason,
  ADD COLUMN IF NOT EXISTS previous_appointment_time TIME NULL AFTER previous_appointment_date,
  ADD COLUMN IF NOT EXISTS active_slot_flag TINYINT(1) AS (
    CASE
      WHEN doctor_id IS NOT NULL
        AND appointment_time IS NOT NULL
        AND status IN ('requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled', 'checked_in')
      THEN 1
      ELSE NULL
    END
  ) VIRTUAL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_appt_active_doctor_slot ON appointments (doctor_id, appointment_date, appointment_time, active_slot_flag);

-- 3. Configurable per-facility appointment slot & dual-reminder policy
CREATE TABLE IF NOT EXISTS appointment_reminder_policies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  first_reminder_hours INT NOT NULL DEFAULT 24,
  second_reminder_hours INT NOT NULL DEFAULT 2,
  slot_duration_minutes INT NOT NULL DEFAULT 30,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  updated_by INT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_arp_facility (facility_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
