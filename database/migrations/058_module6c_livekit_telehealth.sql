-- Migration 058: Module 6C — Persistent Consultation Chat & Shared Document Linkage
-- Additive, idempotent migration for medlink_test

CREATE TABLE IF NOT EXISTS virtual_consultation_messages (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  visit_id INT NULL,
  facility_id INT NOT NULL,
  sender_user_id INT NOT NULL,
  sender_role ENUM('patient', 'guardian', 'doctor') NOT NULL,
  message_text TEXT NOT NULL,
  client_message_id VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_vcm_client_msg (room_id, sender_user_id, client_message_id),
  INDEX idx_vcm_room_created (room_id, created_at, id),
  CONSTRAINT fk_vcm_room FOREIGN KEY (room_id) REFERENCES virtual_consultation_rooms (id),
  CONSTRAINT fk_vcm_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_vcm_sender FOREIGN KEY (sender_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS virtual_consultation_documents (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  document_id INT NOT NULL,
  facility_id INT NOT NULL,
  shared_by_user_id INT NOT NULL,
  shared_by_role ENUM('patient', 'guardian', 'doctor') NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_vcd_room_doc (room_id, document_id),
  INDEX idx_vcd_room (room_id, created_at),
  CONSTRAINT fk_vcd_room FOREIGN KEY (room_id) REFERENCES virtual_consultation_rooms (id),
  CONSTRAINT fk_vcd_document FOREIGN KEY (document_id) REFERENCES patient_documents (id),
  CONSTRAINT fk_vcd_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_vcd_sharer FOREIGN KEY (shared_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
