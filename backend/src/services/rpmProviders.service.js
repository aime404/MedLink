const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

const PROVIDER_ADAPTERS = {
  manual: {
    provider_code: 'manual',
    display_name: 'Manual Patient/Clinician Entry',
    readiness_status: 'manual_ready',
    operational: true,
    required_env_keys: [],
    supported_measurement_types: ['heart_rate', 'blood_pressure', 'spo2', 'temperature', 'blood_glucose', 'respiratory_rate', 'physical_activity', 'sleep', 'fall_inactivity', 'stress_estimate'],
    credential_requirements: 'Authenticated MEDLINK user session only',
    notes: 'Operational via authenticated MEDLINK clinician and patient portal endpoints.',
  },
  apple_health: {
    provider_code: 'apple_health',
    display_name: 'Apple Health / HealthKit',
    readiness_status: 'credential_dependent',
    operational: false,
    required_env_keys: ['RPM_APPLE_HEALTH_SHARED_SECRET'],
    supported_measurement_types: ['heart_rate', 'spo2', 'physical_activity', 'sleep', 'fall_inactivity', 'stress_estimate'],
    credential_requirements: 'iOS HealthKit companion app + RPM_APPLE_HEALTH_SHARED_SECRET',
    notes: 'Adapter contract defined; requires an iOS HealthKit companion app and configured shared secret.',
  },
  google_health_connect: {
    provider_code: 'google_health_connect',
    display_name: 'Android Health Connect',
    readiness_status: 'credential_dependent',
    operational: false,
    required_env_keys: ['RPM_HEALTH_CONNECT_SHARED_SECRET'],
    supported_measurement_types: ['heart_rate', 'blood_pressure', 'spo2', 'temperature', 'blood_glucose', 'physical_activity', 'sleep'],
    credential_requirements: 'Android Health Connect companion app + RPM_HEALTH_CONNECT_SHARED_SECRET',
    notes: 'Adapter contract defined; requires an Android Health Connect companion app and configured secret.',
  },
  fitbit: {
    provider_code: 'fitbit',
    display_name: 'Fitbit Web API',
    readiness_status: 'credential_dependent',
    operational: false,
    required_env_keys: ['FITBIT_CLIENT_ID', 'FITBIT_CLIENT_SECRET'],
    supported_measurement_types: ['heart_rate', 'spo2', 'physical_activity', 'sleep', 'stress_estimate'],
    credential_requirements: 'FITBIT_CLIENT_ID + FITBIT_CLIENT_SECRET',
    notes: 'Adapter contract defined; requires Fitbit developer OAuth credentials.',
  },
  garmin: {
    provider_code: 'garmin',
    display_name: 'Garmin Health API',
    readiness_status: 'credential_dependent',
    operational: false,
    required_env_keys: ['GARMIN_CONSUMER_KEY', 'GARMIN_CONSUMER_SECRET'],
    supported_measurement_types: ['heart_rate', 'spo2', 'respiratory_rate', 'physical_activity', 'sleep', 'stress_estimate'],
    credential_requirements: 'GARMIN_CONSUMER_KEY + GARMIN_CONSUMER_SECRET',
    notes: 'Adapter contract defined; requires Garmin Health partner credentials.',
  },
  bluetooth_bp: {
    provider_code: 'bluetooth_bp',
    display_name: 'Bluetooth Blood Pressure Monitors',
    readiness_status: 'credential_dependent',
    operational: false,
    required_env_keys: ['RPM_BLE_GATEWAY_SECRET'],
    supported_measurement_types: ['blood_pressure', 'heart_rate'],
    credential_requirements: 'Paired BLE gateway or Web Bluetooth bridge + RPM_BLE_GATEWAY_SECRET',
    notes: 'Adapter contract defined; requires paired BLE gateway or Web Bluetooth client bridge.',
  },
  cgm_glucose: {
    provider_code: 'cgm_glucose',
    display_name: 'Glucose Meters & CGM Platforms',
    readiness_status: 'credential_dependent',
    operational: false,
    required_env_keys: ['CGM_PROVIDER_CLIENT_ID', 'CGM_PROVIDER_CLIENT_SECRET'],
    supported_measurement_types: ['blood_glucose'],
    credential_requirements: 'CGM_PROVIDER_CLIENT_ID + CGM_PROVIDER_CLIENT_SECRET',
    notes: 'Adapter contract defined; requires CGM vendor API credentials.',
  },
};

function checkProviderEnvReady(providerCode) {
  const adapter = PROVIDER_ADAPTERS[providerCode];
  if (!adapter) return { exists: false, env_ready: false, missing_env_keys: [] };
  const missing = adapter.required_env_keys.filter((k) => !(process.env[k] || '').trim());
  return {
    exists: true,
    env_ready: missing.length === 0,
    missing_env_keys: missing,
  };
}

async function listProviderStatuses({ facilityIds = null } = {}) {
  const [rows] = await pool.execute(
    `SELECT * FROM rpm_provider_configs
     WHERE facility_id IS NULL ${Array.isArray(facilityIds) && facilityIds.length ? `OR facility_id IN (${facilityIds.map(() => '?').join(',')})` : ''}
     ORDER BY facility_id IS NOT NULL, provider_code`,
    Array.isArray(facilityIds) && facilityIds.length ? facilityIds : []
  );

  const [syncLogs] = await pool.execute(
    `SELECT id, provider_code, facility_id, enrollment_id, status, records_ingested, records_deduplicated, error_message, created_at
     FROM rpm_provider_sync_logs
     ORDER BY id DESC LIMIT 30`
  );

  return Object.values(PROVIDER_ADAPTERS).map((adapter) => {
    const dbRow = rows.find((r) => r.provider_code === adapter.provider_code) || null;
    const envStatus = checkProviderEnvReady(adapter.provider_code);
    const isOperational = adapter.provider_code === 'manual' || (envStatus.env_ready && Boolean(dbRow?.is_enabled));
    return {
      provider_code: adapter.provider_code,
      display_name: dbRow?.display_name || adapter.display_name,
      readiness_status: isOperational ? 'operational' : adapter.readiness_status,
      operational: isOperational,
      connection_status: isOperational ? 'connected' : (envStatus.missing_env_keys.length ? 'pending_configuration' : 'disconnected'),
      is_enabled: Boolean(dbRow?.is_enabled),
      is_configured: adapter.provider_code === 'manual' ? true : envStatus.env_ready,
      missing_env_keys: envStatus.missing_env_keys,
      supported_measurement_types: adapter.supported_measurement_types,
      credential_requirements: adapter.credential_requirements,
      last_sync_attempt_at: dbRow?.last_sync_attempt_at || null,
      last_sync_success_at: dbRow?.last_sync_success_at || null,
      last_sync_error: dbRow?.last_sync_error || null,
      recent_sync_logs: syncLogs.filter((l) => l.provider_code === adapter.provider_code).slice(0, 5),
      notes: adapter.notes,
      updated_at: dbRow?.updated_at || null,
    };
  });
}

async function updateProviderConfig({ providerCode, facilityId = null, isEnabled, configMetadata = null, actorId, facilityIds = null }) {
  const adapter = PROVIDER_ADAPTERS[providerCode];
  if (!adapter) throw new AppError(400, `Unsupported RPM provider '${providerCode}'.`, 'INVALID_PROVIDER');

  if (facilityId && Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(facilityId))) {
    throw new AppError(403, 'Cannot configure RPM provider for an unauthorized facility.', 'FORBIDDEN');
  }

  const envStatus = checkProviderEnvReady(providerCode);
  if (isEnabled && providerCode !== 'manual' && !envStatus.env_ready) {
    throw new AppError(
      400,
      `Provider '${providerCode}' cannot be activated until its credentials (${envStatus.missing_env_keys.join(', ')}) are configured.`,
      'PROVIDER_NOT_OPERATIONAL'
    );
  }

  return withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO rpm_provider_configs (facility_id, provider_code, display_name, readiness_status, is_enabled, is_configured, config_json, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         is_enabled = VALUES(is_enabled),
         is_configured = VALUES(is_configured),
         config_json = COALESCE(VALUES(config_json), config_json),
         updated_by = VALUES(updated_by)`,
      [
        facilityId ? Number(facilityId) : null,
        providerCode,
        adapter.display_name,
        adapter.readiness_status,
        isEnabled ? 1 : 0,
        envStatus.env_ready ? 1 : 0,
        configMetadata ? JSON.stringify(configMetadata) : null,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'rpm_provider_configs',
        recordId: facilityId || 0,
        newValue: { provider_code: providerCode, is_enabled: Boolean(isEnabled), facility_id: facilityId || null },
        reason: 'Updated RPM provider technical configuration',
      },
      conn
    );

    return listProviderStatuses({ facilityIds });
  });
}

async function syncProviderReadings({ providerCode, enrollmentId = null, sharedSecret = null, readings = [], actorId = null }) {
  const adapter = PROVIDER_ADAPTERS[providerCode];
  if (!adapter) {
    throw new AppError(400, `Unsupported RPM provider '${providerCode}'.`, 'INVALID_PROVIDER');
  }
  const envStatus = checkProviderEnvReady(providerCode);
  if (providerCode === 'manual' || !envStatus.env_ready) {
    await pool.execute(
      `INSERT INTO rpm_provider_sync_logs (provider_code, enrollment_id, status, error_message, actor_user_id)
       VALUES (?, ?, 'failed', ?, ?)`,
      [providerCode, enrollmentId ? Number(enrollmentId) : null, 'Provider credentials/adapter not configured', actorId]
    ).catch(() => {});
    await pool.execute(
      `UPDATE rpm_provider_configs SET last_sync_attempt_at = NOW(), last_sync_error = ? WHERE provider_code = ?`,
      ['Provider credentials/adapter not configured', providerCode]
    ).catch(() => {});
    throw new AppError(
      501,
      `External provider synchronization for '${adapter.display_name}' is not configured or operational in this environment.`,
      'PROVIDER_SYNC_NOT_CONFIGURED'
    );
  }

  // Constant-time secret verification when credentials exist in env
  const expectedKeyName = adapter.required_env_keys[adapter.required_env_keys.length - 1];
  const expectedSecret = (process.env[expectedKeyName] || '').trim();
  const providedBuf = Buffer.from(String(sharedSecret || ''), 'utf8');
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    await pool.execute(
      `INSERT INTO rpm_provider_sync_logs (provider_code, enrollment_id, status, error_message, actor_user_id)
       VALUES (?, ?, 'rejected', 'Invalid provider authentication secret', ?)`,
      [providerCode, enrollmentId ? Number(enrollmentId) : null, actorId]
    ).catch(() => {});
    throw new AppError(401, 'Invalid provider authentication credentials.', 'INVALID_PROVIDER_AUTH');
  }

  if (!enrollmentId || !Array.isArray(readings) || readings.length === 0) {
    throw new AppError(400, 'enrollment_id and non-empty readings array are required.', 'VALIDATION_ERROR');
  }

  const rpmSvc = require('./rpm.service');
  const { withTransaction: withTx } = require('../config/db');

  let ingested = 0;
  let deduplicated = 0;
  try {
    await withTx(async (conn) => {
      const [[enr]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ? LIMIT 1`, [Number(enrollmentId)]);
      if (!enr) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');

      const [[device]] = await conn.execute(
        `SELECT * FROM rpm_devices WHERE enrollment_id = ? AND provider_code = ? AND connection_status = 'connected' LIMIT 1`,
        [enr.id, providerCode]
      );
      if (!device) {
        throw new AppError(403, `No active connected '${providerCode}' device is linked to this enrollment.`, 'DEVICE_NOT_LINKED');
      }

      for (const r of readings) {
        if (!adapter.supported_measurement_types.includes(r.parameter_type)) {
          throw new AppError(400, `Provider '${providerCode}' does not support '${r.parameter_type}'.`, 'UNSUPPORTED_PARAMETER');
        }
        try {
          await rpmSvc.recordReadingInternalTx(conn, {
            enrollment: enr,
            device,
            sourceType: 'provider_sync',
            parameterType: r.parameter_type,
            numericValue: r.numeric_value,
            secondaryValue: r.secondary_value ?? null,
            structuredData: r.structured_data ?? null,
            unit: r.unit,
            measuredAt: r.measured_at,
            idempotencyKey: r.idempotency_key,
            deviceMetadata: { provider_code: providerCode },
            emergencyContext: Boolean(r.emergency_context),
            submittedByUserId: actorId,
          });
          ingested += 1;
        } catch (e) {
          if (e.code === 'DUPLICATE_READING') deduplicated += 1;
          else throw e;
        }
      }

      await conn.execute(
        `INSERT INTO rpm_provider_sync_logs (provider_code, facility_id, enrollment_id, status, records_ingested, records_deduplicated, actor_user_id)
         VALUES (?, ?, ?, 'success', ?, ?, ?)`,
        [providerCode, enr.facility_id, enr.id, ingested, deduplicated, actorId]
      );
      await conn.execute(
        `UPDATE rpm_provider_configs SET last_sync_attempt_at = NOW(), last_sync_success_at = NOW(), last_sync_error = NULL WHERE provider_code = ?`,
        [providerCode]
      );
    });
    return { provider_code: providerCode, status: 'success', records_ingested: ingested, records_deduplicated: deduplicated };
  } catch (err) {
    await pool.execute(
      `INSERT INTO rpm_provider_sync_logs (provider_code, enrollment_id, status, error_message, actor_user_id)
       VALUES (?, ?, 'failed', ?, ?)`,
      [providerCode, Number(enrollmentId), String(err.message || 'Sync failed').slice(0, 255), actorId]
    ).catch(() => {});
    await pool.execute(
      `UPDATE rpm_provider_configs SET last_sync_attempt_at = NOW(), last_sync_error = ? WHERE provider_code = ?`,
      [String(err.message || 'Sync failed').slice(0, 255), providerCode]
    ).catch(() => {});
    throw err;
  }
}

module.exports = {
  PROVIDER_ADAPTERS,
  listProviderStatuses,
  updateProviderConfig,
  syncProviderReadings,
};
