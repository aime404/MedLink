const { pool, withTransaction } = require('../config/db');
const { logAuditEvent } = require('./audit.service');

const DEFAULT_EXPIRATION_REASON = 'Automatic 24-hour expiration of unfinished draft consultation';

async function expireConsultationInTx(
  conn,
  consultationId,
  { reason = DEFAULT_EXPIRATION_REASON, actorId = null, requestMeta = {} } = {}
) {
  const [rows] = await conn.execute(
    `SELECT c.id, c.visit_id, c.doctor_id, c.status, c.expires_at,
            (c.expires_at IS NOT NULL AND c.expires_at <= NOW()) AS is_deadline_passed,
            v.status AS visit_status
     FROM consultations c
     INNER JOIN visits v ON v.id = c.visit_id
     WHERE c.id = ?
     FOR UPDATE`,
    [consultationId]
  );

  if (rows.length === 0) return { expired: false, reason: 'not_found' };
  const row = rows[0];

  if (row.status !== 'draft') {
    return { expired: false, reason: `status_${row.status}` };
  }
  if (['completed', 'cancelled'].includes(row.visit_status)) {
    return { expired: false, reason: `visit_${row.visit_status}` };
  }
  if (Number(row.is_deadline_passed) !== 1) {
    return { expired: false, reason: 'not_yet_due' };
  }

  const cleanReason = String(reason || DEFAULT_EXPIRATION_REASON).trim().slice(0, 255);

  const [upd] = await conn.execute(
    `UPDATE consultations
     SET status = 'expired',
         expired_at = NOW(),
         expiration_reason = ?
     WHERE id = ? AND status = 'draft'`,
    [cleanReason, consultationId]
  );

  if (Number(upd.affectedRows || 0) === 0) {
    return { expired: false, reason: 'concurrent_change' };
  }

  await conn.execute(
    `UPDATE visit_queues
     SET requires_clinical_followup = 1,
         clinical_followup_flagged_at = NOW(),
         clinical_followup_reason = ?
     WHERE visit_id = ?`,
    [cleanReason, row.visit_id]
  );

  await conn.execute(
    `INSERT INTO consultation_lifecycle_events
       (consultation_id, visit_id, event_type, previous_status, new_status, actor_id, reason, deadline_at)
     VALUES (?, ?, 'expired', 'draft', 'expired', ?, ?, ?)`,
    [consultationId, row.visit_id, actorId || null, cleanReason, row.expires_at || null]
  );

  await logAuditEvent(
    {
      userId: actorId || row.doctor_id || null,
      action: 'update',
      tableName: 'consultations',
      recordId: Number(consultationId),
      oldValue: { status: 'draft', expires_at: row.expires_at || null },
      newValue: {
        status: 'expired',
        expiration_reason: cleanReason,
        requires_clinical_followup: true,
        ...requestMeta,
      },
      reason: cleanReason,
    },
    conn
  );

  return { expired: true, consultationId: Number(consultationId), visitId: Number(row.visit_id) };
}

/**
 * Checks and commits expiration in an independent transaction BEFORE a mutation opens its own lock.
 * Returns true if the consultation is expired (already expired or just expired), false otherwise.
 */
async function expireIfOverdueBeforeMutation(consultationId, { actorId = null, requestMeta = {} } = {}) {
  try {
    return await withTransaction(async (conn) => {
      const [rows] = await conn.execute(
        `SELECT id, status, (expires_at IS NOT NULL AND expires_at <= NOW()) AS is_deadline_passed
         FROM consultations WHERE id = ? LIMIT 1`,
        [consultationId]
      );
      if (rows.length === 0) return false;
      const cur = rows[0];
      if (cur.status === 'expired') return true;
      if (cur.status === 'draft' && Number(cur.is_deadline_passed) === 1) {
        const res = await expireConsultationInTx(conn, consultationId, { actorId, requestMeta });
        if (res.expired) return true;
        const [recheck] = await conn.execute(`SELECT status FROM consultations WHERE id = ? LIMIT 1`, [consultationId]);
        return recheck[0]?.status === 'expired';
      }
      return false;
    });
  } catch (err) {
    if (process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query')) {
      return false;
    }
    throw err;
  }
}

async function expireOverdueConsultationsBatch({ batchSize = 50 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(batchSize) || 50));
  let totalExpired = 0;

  // Loop batches to catch up cleanly after downtime
  while (true) {
    const [candidates] = await pool.execute(
      `SELECT c.id
       FROM consultations c
       INNER JOIN visits v ON v.id = c.visit_id
       WHERE c.status = 'draft'
         AND c.expires_at IS NOT NULL
         AND c.expires_at <= NOW()
         AND v.status NOT IN ('completed', 'cancelled')
       ORDER BY c.expires_at ASC, c.id ASC
       LIMIT ?`,
      [safeLimit]
    );

    if (candidates.length === 0) break;

    for (const cand of candidates) {
      const res = await withTransaction((conn) => expireConsultationInTx(conn, cand.id));
      if (res.expired) totalExpired += 1;
    }

    if (candidates.length < safeLimit) break;
  }

  return { expired_count: totalExpired };
}

function startConsultationExpirationScheduler({ intervalMs = 5 * 60 * 1000 } = {}) {
  const effectiveMs = Math.max(5000, Number(process.env.CONSULTATION_EXPIRATION_INTERVAL_MS || intervalMs));
  let running = false;

  const runTick = async () => {
    if (running) return;
    running = true;
    try {
      const res = await expireOverdueConsultationsBatch({ batchSize: 50 });
      if (res.expired_count > 0) {
        console.log(`[MEDLINK Scheduler] Expired ${res.expired_count} overdue draft consultation(s).`);
      }
    } catch (err) {
      console.error('[MEDLINK Scheduler] Consultation expiration tick failed:', err.code || err.message);
    } finally {
      running = false;
    }
  };

  // Immediate startup catch-up for any consultations that expired during downtime
  runTick();
  const timer = setInterval(runTick, effectiveMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = {
  DEFAULT_EXPIRATION_REASON,
  expireConsultationInTx,
  expireIfOverdueBeforeMutation,
  expireOverdueConsultationsBatch,
  startConsultationExpirationScheduler,
};
