-- MEDLINK Stage 5E: Hospital Operations Integration & Management Control
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('ops.overview.view', 'View Unified Hospital Operations Overview', 'Operations', 'View cross-module hospital operations overview and management reports', 'ops', 'overview', 'view', 'facility'),
  ('ops.department.manage', 'Manage Department Operations', 'Operations', 'View and oversee assigned department operations', 'ops', 'department', 'manage', 'department'),
  ('ops.alerts.manage', 'Manage Operational Alerts & Escalations', 'Operations', 'Sync, acknowledge, escalate, and resolve operational alerts', 'ops', 'alerts', 'manage', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('managing_director', 'director_of_finance', 'hr_manager', 'department_head')
  AND p.permission_code IN ('ops.overview.view', 'ops.department.manage', 'ops.alerts.manage');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name = 'auditor'
  AND p.permission_code = 'ops.overview.view';

CREATE TABLE IF NOT EXISTS operational_alerts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  department_id INT NULL,
  alert_type VARCHAR(60) NOT NULL,
  severity ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'medium',
  source_table VARCHAR(80) NOT NULL,
  source_id BIGINT NOT NULL,
  source_key VARCHAR(120) NOT NULL,
  status ENUM('open', 'acknowledged', 'escalated', 'resolved') NOT NULL DEFAULT 'open',
  unresolved_key VARCHAR(120) GENERATED ALWAYS AS (
    CASE WHEN status IN ('open', 'acknowledged', 'escalated') THEN source_key ELSE NULL END
  ) VIRTUAL,
  title VARCHAR(180) NOT NULL,
  description VARCHAR(500) NULL,
  assigned_role VARCHAR(60) NULL,
  assigned_user_id INT NULL,
  acknowledged_by INT NULL,
  acknowledged_at DATETIME NULL,
  resolved_by INT NULL,
  resolved_at DATETIME NULL,
  resolution_notes VARCHAR(500) NULL,
  escalation_level INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_oa_unresolved (unresolved_key),
  KEY idx_oa_fac_status (facility_id, status, severity),
  CONSTRAINT fk_oa_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_oa_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_oa_ack FOREIGN KEY (acknowledged_by) REFERENCES users(id),
  CONSTRAINT fk_oa_res FOREIGN KEY (resolved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS operational_alert_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  alert_id BIGINT NOT NULL,
  action ENUM('created', 'acknowledged', 'escalated', 'resolved') NOT NULL,
  notes VARCHAR(500) NULL,
  actor_id INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_oae_alert FOREIGN KEY (alert_id) REFERENCES operational_alerts(id),
  CONSTRAINT fk_oae_actor FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
