const os = require('node:os');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const stage5e = require('./stage5eHospitalOps.service');

const VALID_CATEGORIES = new Set(['approvals', 'finance', 'hr', 'workforce', 'procurement', 'inventory', 'clinical', 'appointments', 'system']);

// ============================================================================
// MODULE A & B — NOTIFICATIONS & PREFERENCES
// ============================================================================

async function createNotification({
  recipientUserId,
  facilityId = null,
  departmentId = null,
  category,
  severity = 'medium',
  title,
  message,
  sourceModule = null,
  sourceTable = null,
  sourceId = null,
  actionUrl = null,
  eventKey = null,
  isMandatory = false,
  deliverChannels = [],
} = {}) {
  if (!recipientUserId || !VALID_CATEGORIES.has(category) || !title || !message) {
    throw new AppError(400, 'recipientUserId, valid category, title, and message are required.', 'VALIDATION_ERROR');
  }

  const [[pref]] = await pool.execute(
    `SELECT * FROM notification_preferences WHERE user_id = ? AND category = ?`,
    [Number(recipientUserId), category]
  );

  // Security-critical / mandatory notifications cannot be silently disabled
  const inAppAllowed = isMandatory ? true : (pref ? Boolean(pref.in_app_enabled) : true);
  if (!inAppAllowed) {
    return { skipped: true, reason: 'USER_PREFERENCE_DISABLED' };
  }

  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT IGNORE INTO notifications
         (facility_id, department_id, recipient_user_id, category, severity, title, message, source_module, source_table, source_id, action_url, event_key, is_mandatory)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        facilityId ? Number(facilityId) : null,
        departmentId ? Number(departmentId) : null,
        Number(recipientUserId),
        category,
        severity,
        String(title).slice(0, 180),
        String(message).slice(0, 500),
        sourceModule,
        sourceTable,
        sourceId ? Number(sourceId) : null,
        actionUrl,
        eventKey ? String(eventKey).slice(0, 160) : null,
        isMandatory ? 1 : 0,
      ]
    );

    if (ins.affectedRows === 0) {
      return { deduplicated: true, event_key: eventKey };
    }
    const notificationId = ins.insertId;

    // Enqueue external deliveries only if requested/enabled and recipient has valid address
    const [[userRow]] = await conn.execute(`SELECT email FROM users WHERE id = ?`, [Number(recipientUserId)]);
    const channelsToTry = new Set(deliverChannels);
    if (pref?.email_enabled) channelsToTry.add('email');
    if (pref?.sms_enabled) channelsToTry.add('sms');

    for (const ch of channelsToTry) {
      if (!['email', 'sms'].includes(ch)) continue;
      const [[prov]] = await conn.execute(`SELECT * FROM notification_provider_configs WHERE channel = ?`, [ch]);
      if (!prov || (!prov.is_enabled && prov.provider_name !== 'mock')) continue;

      const dest = ch === 'email' ? (userRow?.email || '') : (deliverChannels.smsPhone || '');
      if (!dest || (ch === 'email' && !String(dest).includes('@'))) continue;

      await conn.execute(
        `INSERT IGNORE INTO notification_deliveries
           (notification_id, facility_id, channel, recipient_address, provider_name, status)
         VALUES (?, ?, ?, ?, ?, 'pending')`,
        [notificationId, facilityId ? Number(facilityId) : null, ch, String(dest).slice(0, 150), prov.provider_name]
      );
    }

    const [[row]] = await conn.execute(`SELECT * FROM notifications WHERE id = ?`, [notificationId]);
    return row;
  });
}

async function listMyNotifications({ userId, category = null, isRead = null, from = null, to = null, page = 1, limit = 25 } = {}) {
  const params = [Number(userId)];
  let where = 'WHERE recipient_user_id = ?';
  if (category && VALID_CATEGORIES.has(category)) {
    where += ' AND category = ?';
    params.push(category);
  }
  if (isRead === 'true' || isRead === '1' || isRead === true) {
    where += ' AND is_read = 1';
  } else if (isRead === 'false' || isRead === '0' || isRead === false) {
    where += ' AND is_read = 0';
  }
  if (from) {
    where += ' AND DATE(created_at) >= ?';
    params.push(String(from).slice(0, 10));
  }
  if (to) {
    where += ' AND DATE(created_at) <= ?';
    params.push(String(to).slice(0, 10));
  }

  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
  const offset = (safePage - 1) * safeLimit;

  const [[cntRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM notifications ${where}`, params);
  const [[unreadRow]] = await pool.execute(`SELECT COUNT(*) AS unread_count FROM notifications WHERE recipient_user_id = ? AND is_read = 0`, [Number(userId)]);
  const [items] = await pool.execute(
    `SELECT * FROM notifications ${where} ORDER BY id DESC LIMIT ${safeLimit} OFFSET ${offset}`,
    params
  );

  return {
    items,
    unread_count: Number(unreadRow?.unread_count || 0),
    pagination: { page: safePage, limit: safeLimit, total: Number(cntRow?.total || 0) },
  };
}

async function markNotificationAsRead({ notificationId, userId }) {
  const [res] = await pool.execute(
    `UPDATE notifications SET is_read = 1, read_at = NOW() WHERE id = ? AND recipient_user_id = ?`,
    [Number(notificationId), Number(userId)]
  );
  if (res.affectedRows === 0) {
    throw new AppError(404, 'Notification not found.', 'NOTIFICATION_NOT_FOUND');
  }
  const [[row]] = await pool.execute(`SELECT * FROM notifications WHERE id = ?`, [Number(notificationId)]);
  return row;
}

async function markAllNotificationsAsRead({ userId }) {
  const [res] = await pool.execute(
    `UPDATE notifications SET is_read = 1, read_at = NOW() WHERE recipient_user_id = ? AND is_read = 0`,
    [Number(userId)]
  );
  return { marked_read: res.affectedRows };
}

async function getMyPreferences({ userId }) {
  const [rows] = await pool.execute(`SELECT * FROM notification_preferences WHERE user_id = ? ORDER BY category ASC`, [Number(userId)]);
  return rows;
}

async function updateMyPreference({ userId, category, inAppEnabled = true, emailEnabled = false, smsEnabled = false, reminderHoursBefore = 24, requestMeta = {} }) {
  if (!VALID_CATEGORIES.has(category)) {
    throw new AppError(400, 'Invalid notification category.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO notification_preferences (user_id, category, in_app_enabled, email_enabled, sms_enabled, reminder_hours_before)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         in_app_enabled = VALUES(in_app_enabled),
         email_enabled = VALUES(email_enabled),
         sms_enabled = VALUES(sms_enabled),
         reminder_hours_before = VALUES(reminder_hours_before)`,
      [Number(userId), category, inAppEnabled ? 1 : 0, emailEnabled ? 1 : 0, smsEnabled ? 1 : 0, Math.max(1, Number(reminderHoursBefore) || 24)]
    );
    await logAuditEvent({ userId, action: 'update', tableName: 'notification_preferences', recordId: Number(userId), newValue: { category, inAppEnabled, emailEnabled, smsEnabled }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM notification_preferences WHERE user_id = ? AND category = ?`, [Number(userId), category]);
    return row;
  });
}

// ============================================================================
// MODULE E & G — MOCK-SAFE EMAIL/SMS DELIVERY & RETRY RELIABILITY
// ============================================================================

function mockProviderSend({ channel, recipientAddress, title, simulateFailure = false }) {
  if (simulateFailure || String(recipientAddress).includes('fail')) {
    return { ok: false, error: `Mock ${channel} provider simulated delivery failure.` };
  }
  return {
    ok: true,
    providerMessageId: `MOCK-${channel.toUpperCase()}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
  };
}

async function listProviders() {
  const [rows] = await pool.execute(`SELECT * FROM notification_provider_configs ORDER BY channel ASC`);
  return rows;
}

async function updateProviderConfig({ channel, providerName = 'mock', isEnabled = false, senderIdentity = null, actorId, requestMeta = {} }) {
  if (!['email', 'sms'].includes(channel)) throw new AppError(400, 'channel must be email or sms.', 'VALIDATION_ERROR');
  // Never claim external production provider is configured without real verified credentials
  const isConfigured = providerName === 'mock' ? 0 : 0;
  const note = 'Mock provider active; real external credentials are not configured in source code.';
  return withTransaction(async (conn) => {
    await conn.execute(
      `UPDATE notification_provider_configs
       SET provider_name = ?, is_enabled = ?, is_configured = ?, sender_identity = ?, config_status_note = ?, updated_by = ?
       WHERE channel = ?`,
      [String(providerName).slice(0, 60), isEnabled ? 1 : 0, isConfigured, senderIdentity || null, note, actorId, channel]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'notification_provider_configs', recordId: channel === 'email' ? 1 : 2, newValue: { channel, providerName, isEnabled }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM notification_provider_configs WHERE channel = ?`, [channel]);
    return row;
  });
}

async function listDeliveries({ status = null, channel = null } = {}) {
  const params = [];
  let where = 'WHERE 1=1';
  if (status) {
    where += ' AND d.status = ?';
    params.push(String(status));
  }
  if (channel) {
    where += ' AND d.channel = ?';
    params.push(String(channel));
  }
  const [rows] = await pool.execute(
    `SELECT d.*, n.title, n.category
     FROM notification_deliveries d
     JOIN notifications n ON n.id = d.notification_id
     ${where}
     ORDER BY d.id DESC LIMIT 100`,
    params
  );
  return rows;
}

async function dispatchSingleDelivery(deliveryId, { simulateFailure = false } = {}) {
  return withTransaction(async (conn) => {
    const [[del]] = await conn.execute(
      `SELECT d.*, n.title
       FROM notification_deliveries d
       JOIN notifications n ON n.id = d.notification_id
       WHERE d.id = ? FOR UPDATE`,
      [Number(deliveryId)]
    );
    if (!del) throw new AppError(404, 'Delivery record not found.', 'DELIVERY_NOT_FOUND');
    if (del.status === 'sent') {
      return { already_sent: true, delivery: del };
    }
    if (del.attempt_count >= del.max_attempts) {
      await conn.execute(`UPDATE notification_deliveries SET status = 'failed' WHERE id = ?`, [del.id]);
      const [[failedRow]] = await conn.execute(`SELECT * FROM notification_deliveries WHERE id = ?`, [del.id]);
      return { max_attempts_reached: true, delivery: failedRow };
    }

    const nextAttempt = del.attempt_count + 1;
    const res = mockProviderSend({
      channel: del.channel,
      recipientAddress: del.recipient_address,
      title: del.title,
      simulateFailure,
    });

    if (res.ok) {
      await conn.execute(
        `UPDATE notification_deliveries
         SET status = 'sent', attempt_count = ?, provider_message_id = ?, last_error = NULL, sent_at = NOW(), next_retry_at = NULL
         WHERE id = ?`,
        [nextAttempt, res.providerMessageId, del.id]
      );
    } else {
      const exhausted = nextAttempt >= del.max_attempts;
      await conn.execute(
        `UPDATE notification_deliveries
         SET status = ?, attempt_count = ?, last_error = ?,
             next_retry_at = CASE WHEN ? THEN NULL ELSE DATE_ADD(NOW(), INTERVAL ? MINUTE) END
         WHERE id = ?`,
        [exhausted ? 'failed' : 'retrying', nextAttempt, res.error, exhausted ? 1 : 0, Math.pow(2, nextAttempt), del.id]
      );
    }
    const [[updated]] = await conn.execute(`SELECT * FROM notification_deliveries WHERE id = ?`, [del.id]);
    return { delivery: updated };
  });
}

async function manualRetryDelivery({ deliveryId, actorId, requestMeta = {} }) {
  const [[del]] = await pool.execute(`SELECT * FROM notification_deliveries WHERE id = ?`, [Number(deliveryId)]);
  if (!del) throw new AppError(404, 'Delivery record not found.', 'DELIVERY_NOT_FOUND');
  if (del.status === 'sent') {
    throw new AppError(409, 'Delivery already succeeded and cannot be re-sent.', 'ALREADY_SENT');
  }
  await pool.execute(`UPDATE notification_deliveries SET max_attempts = GREATEST(max_attempts, attempt_count + 1), status = 'retrying' WHERE id = ?`, [del.id]);
  await logAuditEvent({ userId: actorId, action: 'update', tableName: 'notification_deliveries', recordId: del.id, newValue: { manual_retry: true }, ...requestMeta });
  return dispatchSingleDelivery(del.id);
}

// ============================================================================
// MODULE C & F — AUTOMATION JOBS & DATABASE-LOCKED SCHEDULER
// ============================================================================

async function listJobs() {
  const [jobs] = await pool.execute(`SELECT * FROM automation_jobs ORDER BY id ASC`);
  const [recentRuns] = await pool.execute(`SELECT * FROM automation_job_runs ORDER BY id DESC LIMIT 30`);
  return { jobs, recent_runs: recentRuns };
}

async function executeJobLogic(jobCode) {
  let processed = 0;
  if (jobCode === 'appointment_reminders') {
    const [rows] = await pool.execute(
      `SELECT a.id, a.appointment_no, a.facility_id,
              DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date_str,
              TIME_FORMAT(a.appointment_time, '%H:%i') AS appointment_time_str,
              a.doctor_id, a.patient_id, ppa.user_id AS patient_user_id,
              COALESCE(arp.first_reminder_hours, 24) AS first_reminder_hours,
              COALESCE(arp.second_reminder_hours, 2) AS second_reminder_hours,
              TIMESTAMPDIFF(MINUTE, NOW(), CONCAT(a.appointment_date, ' ', COALESCE(a.appointment_time, '09:00:00'))) / 60.0 AS hours_until
       FROM appointments a
       LEFT JOIN patient_portal_accounts ppa ON ppa.patient_id = a.patient_id AND ppa.is_active = 1
       LEFT JOIN appointment_reminder_policies arp ON arp.facility_id = a.facility_id AND arp.is_active = 1
       WHERE a.status IN ('requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled')
         AND a.appointment_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 2 DAY)
       LIMIT 100`
    );
    for (const r of rows) {
      const dateStr = r.appointment_date_str;
      const timeLabel = r.appointment_time_str || '09:00';
      const hoursUntil = Number(r.hours_until ?? 999);
      const firstHrs = Number(r.first_reminder_hours || 24);
      const secondHrs = Number(r.second_reminder_hours || 2);

      if (r.doctor_id && hoursUntil <= firstHrs && hoursUntil >= -1) {
        await createNotification({
          recipientUserId: r.doctor_id,
          facilityId: r.facility_id,
          category: 'appointments',
          severity: 'low',
          title: 'Upcoming Appointment Reminder',
          message: `Scheduled appointment ${r.appointment_no || `#${r.id}`} on ${dateStr} at ${timeLabel}.`,
          sourceModule: 'appointments',
          sourceTable: 'appointments',
          sourceId: r.id,
          actionUrl: '/appointments',
          eventKey: `appt_rem:${r.id}:${dateStr}`,
        });
        processed += 1;
      }

      if (r.patient_user_id && hoursUntil > 0 && hoursUntil <= firstHrs) {
        await createNotification({
          recipientUserId: r.patient_user_id,
          facilityId: r.facility_id,
          category: 'appointments',
          severity: 'low',
          title: 'Appointment Reminder (1st Notice)',
          message: `Reminder: Your appointment ${r.appointment_no || `#${r.id}`} is scheduled for ${dateStr} at ${timeLabel}.`,
          sourceModule: 'appointments',
          sourceTable: 'appointments',
          sourceId: r.id,
          actionUrl: '/patient-portal',
          eventKey: `appt_rem_1:${r.id}:${dateStr}`,
        });
        processed += 1;
      }

      if (r.patient_user_id && hoursUntil > 0 && hoursUntil <= secondHrs) {
        await createNotification({
          recipientUserId: r.patient_user_id,
          facilityId: r.facility_id,
          category: 'appointments',
          severity: 'medium',
          title: 'Appointment Reminder (Final Notice)',
          message: `Final reminder: Your appointment ${r.appointment_no || `#${r.id}`} is today at ${timeLabel}.`,
          sourceModule: 'appointments',
          sourceTable: 'appointments',
          sourceId: r.id,
          actionUrl: '/patient-portal',
          eventKey: `appt_rem_2:${r.id}:${dateStr}`,
        });
        processed += 1;
      }
    }
  } else if (jobCode === 'shift_reminders') {
    const [rows] = await pool.execute(
      `SELECT s.id, s.facility_id, s.department_id, s.shift_date, e.user_id
       FROM hr_shift_assignments s
       JOIN hr_employees e ON e.id = s.employee_id
       WHERE s.status IN ('assigned', 'confirmed')
         AND s.shift_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 1 DAY)
         AND e.user_id IS NOT NULL
       LIMIT 50`
    );
    for (const r of rows) {
      await createNotification({
        recipientUserId: r.user_id,
        facilityId: r.facility_id,
        departmentId: r.department_id,
        category: 'workforce',
        severity: 'low',
        title: 'Upcoming Shift Reminder',
        message: `You are scheduled for shift #${r.id} on ${String(r.shift_date).slice(0, 10)}.`,
        sourceModule: 'workforce',
        sourceTable: 'hr_shift_assignments',
        sourceId: r.id,
        actionUrl: '/workforce',
        eventKey: `shift_rem:${r.id}`,
      });
      processed += 1;
    }
  } else if (jobCode === 'credential_expiry_reminders') {
    const [rows] = await pool.execute(
      `SELECT c.id, c.facility_id, c.award_name, c.expiry_date, e.user_id
       FROM hr_staff_credentials c
       JOIN hr_employees e ON e.id = c.employee_id
       WHERE c.expiry_date IS NOT NULL AND c.expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)
         AND e.user_id IS NOT NULL
       LIMIT 50`
    );
    for (const r of rows) {
      await createNotification({
        recipientUserId: r.user_id,
        facilityId: r.facility_id,
        category: 'hr',
        severity: 'high',
        title: 'Credential Expiration Reminder',
        message: `Credential '${r.award_name}' expires on ${String(r.expiry_date).slice(0, 10)}.`,
        sourceModule: 'hr',
        sourceTable: 'hr_staff_credentials',
        sourceId: r.id,
        actionUrl: '/workforce',
        eventKey: `cred_rem:${r.id}`,
        isMandatory: true,
      });
      processed += 1;
    }
  } else if (jobCode === 'low_stock_alert_sync') {
    const syncRes = await stage5e.syncOperationalAlerts({ actorId: 1 }).catch(() => ({ newly_created: 0 }));
    processed = Number(syncRes?.newly_created || 0);
  } else if (jobCode === 'rpm_missing_readings_check') {
    const rpmAlertsSvc = require('./rpmAlerts.service');
    processed = await rpmAlertsSvc.runMissingReadingsCheckJob();
  }
  return processed;
}

async function runJobWithLock(jobCode, { actorId = null } = {}) {
  const lockOwner = `${os.hostname()}-${process.pid}-${Date.now()}`;
  const [lockRes] = await pool.execute(
    `UPDATE automation_jobs
     SET status = 'running', locked_by = ?, locked_at = NOW(), last_run_at = NOW()
     WHERE job_code = ? AND is_enabled = 1
       AND (status <> 'running' OR locked_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE))`,
    [lockOwner, jobCode]
  );

  if (lockRes.affectedRows === 0) {
    return { skipped: true, reason: 'JOB_LOCKED_OR_DISABLED', job_code: jobCode };
  }

  const [[job]] = await pool.execute(`SELECT * FROM automation_jobs WHERE job_code = ?`, [jobCode]);
  const [runIns] = await pool.execute(
    `INSERT INTO automation_job_runs (job_id, status, started_at) VALUES (?, 'running', NOW())`,
    [job.id]
  );
  const runId = runIns.insertId;

  try {
    const processed = await executeJobLogic(jobCode);
    await pool.execute(
      `UPDATE automation_jobs
       SET status = 'idle', locked_by = NULL, locked_at = NULL, last_success_at = NOW(), last_error = NULL,
           next_run_at = DATE_ADD(NOW(), INTERVAL interval_minutes MINUTE)
       WHERE id = ?`,
      [job.id]
    );
    await pool.execute(
      `UPDATE automation_job_runs SET status = 'completed', finished_at = NOW(), items_processed = ? WHERE id = ?`,
      [processed, runId]
    );
    if (actorId) {
      await logAuditEvent({ userId: actorId, action: 'update', tableName: 'automation_jobs', recordId: job.id, newValue: { job_code: jobCode, items_processed: processed } });
    }
    return { job_code: jobCode, status: 'completed', items_processed: processed };
  } catch (err) {
    const msg = String(err?.message || 'Job failed').slice(0, 255);
    await pool.execute(
      `UPDATE automation_jobs SET status = 'failed', locked_by = NULL, locked_at = NULL, last_error = ? WHERE id = ?`,
      [msg, job.id]
    );
    await pool.execute(
      `UPDATE automation_job_runs SET status = 'failed', finished_at = NOW(), error_message = ? WHERE id = ?`,
      [msg, runId]
    );
    throw err;
  }
}

function startAutomationScheduler({ intervalMs = 5 * 60 * 1000 } = {}) {
  const effectiveMs = Math.max(10000, Number(intervalMs) || 300000);
  const runTick = async () => {
    try {
      const [dueJobs] = await pool.execute(
        `SELECT job_code FROM automation_jobs WHERE is_enabled = 1 AND (next_run_at IS NULL OR next_run_at <= NOW())`
      );
      for (const j of dueJobs) {
        await runJobWithLock(j.job_code).catch(() => {});
      }
    } catch {
      // ignore background tick errors so process stays healthy
    }
  };
  const timer = setInterval(runTick, effectiveMs);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = {
  createNotification,
  listMyNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  getMyPreferences,
  updateMyPreference,
  listProviders,
  updateProviderConfig,
  listDeliveries,
  dispatchSingleDelivery,
  manualRetryDelivery,
  listJobs,
  runJobWithLock,
  startAutomationScheduler,
};
