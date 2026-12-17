const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_CHALLENGE_ATTEMPTS = 5;

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(base32Str) {
  const clean = String(base32Str || '')
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateBase32Secret(byteLength = 20) {
  return base32Encode(crypto.randomBytes(byteLength));
}

function computeTotpForStep(base32Secret, step, digits = 6) {
  const key = base32Decode(base32Secret);
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(step / 0x100000000);
  const low = step >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, '0');
}

function computeTotp(base32Secret, { timeMs = Date.now(), stepSeconds = 30, digits = 6 } = {}) {
  const step = Math.floor(timeMs / 1000 / stepSeconds);
  return computeTotpForStep(base32Secret, step, digits);
}

function verifyTotpCode(
  base32Secret,
  code,
  { timeMs = Date.now(), stepSeconds = 30, window = env.mfa.totpWindow, lastVerifiedStep = null } = {}
) {
  const normalized = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, reason: 'INVALID_FORMAT' };
  }
  const currentStep = Math.floor(timeMs / 1000 / stepSeconds);
  const codeBuf = Buffer.from(normalized, 'utf8');

  let matchedStep = null;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidateStep = currentStep + offset;
    if (candidateStep < 0) continue;
    const expected = computeTotpForStep(base32Secret, candidateStep, 6);
    const expBuf = Buffer.from(expected, 'utf8');
    if (crypto.timingSafeEqual(codeBuf, expBuf)) {
      matchedStep = candidateStep;
      break;
    }
  }

  if (matchedStep === null) {
    return { valid: false, reason: 'MISMATCH' };
  }
  if (lastVerifiedStep !== null && lastVerifiedStep !== undefined && matchedStep <= Number(lastVerifiedStep)) {
    return { valid: false, reason: 'TOTP_REPLAYED', matchedStep };
  }
  return { valid: true, matchedStep };
}

function encryptSecret(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', env.mfa.encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { ciphertext, iv, authTag };
}

function decryptSecret(ciphertext, iv, authTag) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', env.mfa.encryptionKey, Buffer.from(iv));
  decipher.setAuthTag(Buffer.from(authTag));
  const plain = Buffer.concat([decipher.update(Buffer.from(ciphertext)), decipher.final()]);
  return plain.toString('utf8');
}

function generateRecoveryCodes(count = 8) {
  const codes = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = crypto.randomBytes(10);
    let raw = '';
    for (let j = 0; j < 10; j += 1) {
      raw += RECOVERY_ALPHABET[bytes[j] % RECOVERY_ALPHABET.length];
    }
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
  }
  return codes;
}

function normalizeRecoveryCode(code) {
  return String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function hashRecoveryCode(userId, code) {
  const normalized = normalizeRecoveryCode(code);
  return crypto
    .createHmac('sha256', env.mfa.encryptionKey)
    .update(`${Number(userId)}:${normalized}`)
    .digest('hex');
}

async function getUserMfaStatus(userId) {
  const [rows] = await pool.execute(
    `SELECT status, enrolled_at, disabled_at
     FROM user_mfa_credentials
     WHERE user_id = ?
     LIMIT 1`,
    [userId]
  );
  const [[rcRow]] = await pool.execute(
    `SELECT COUNT(*) AS remaining_recovery_codes
     FROM user_mfa_recovery_codes
     WHERE user_id = ? AND used_at IS NULL`,
    [userId]
  );
  const cred = rows[0] || null;
  return {
    mfa_enabled: Boolean(cred && cred.status === 'enabled'),
    status: cred ? cred.status : 'not_enrolled',
    enrolled_at: cred ? cred.enrolled_at : null,
    remaining_recovery_codes: Number(rcRow?.remaining_recovery_codes || 0),
  };
}

async function beginTotpEnrollment({ userId, email, requestMeta = {} }) {
  const secret = generateBase32Secret(20);
  const { ciphertext, iv, authTag } = encryptSecret(secret);

  await withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT id, status FROM user_mfa_credentials WHERE user_id = ? FOR UPDATE`,
      [userId]
    );
    if (existing.length > 0 && existing[0].status === 'enabled') {
      throw new AppError(
        409,
        'MFA is already enabled for this account. Use recovery-code regeneration or admin reset if needed.',
        'MFA_ALREADY_ENABLED'
      );
    }

    if (existing.length > 0) {
      await conn.execute(
        `UPDATE user_mfa_credentials
         SET secret_ciphertext = ?, secret_iv = ?, secret_auth_tag = ?, key_version = 1,
             status = 'pending_enrollment', last_verified_step = NULL, enrolled_at = NULL,
             disabled_at = NULL, disabled_by = NULL, reset_reason = NULL
         WHERE user_id = ?`,
        [ciphertext, iv, authTag, userId]
      );
    } else {
      await conn.execute(
        `INSERT INTO user_mfa_credentials
           (user_id, method, secret_ciphertext, secret_iv, secret_auth_tag, key_version, status)
         VALUES (?, 'totp', ?, ?, ?, 1, 'pending_enrollment')`,
        [userId, ciphertext, iv, authTag]
      );
    }

    await conn.execute(`UPDATE users SET mfa_enabled = 0 WHERE id = ?`, [userId]);

    await logAuditEvent(
      {
        userId,
        action: 'update',
        tableName: 'user_mfa_credentials',
        recordId: userId,
        newValue: { status: 'pending_enrollment', method: 'totp', ...requestMeta },
        reason: 'Started TOTP MFA enrollment',
      },
      conn
    );
  });

  const label = encodeURIComponent(`${env.mfa.issuer}:${email}`);
  const issuer = encodeURIComponent(env.mfa.issuer);
  const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;

  return {
    issuer: env.mfa.issuer,
    account_name: email,
    otpauth_uri: otpauthUri,
    manual_entry_key: secret,
    status: 'pending_enrollment',
  };
}

async function confirmTotpEnrollment({ userId, code, requestMeta = {} }) {
  const recoveryCodes = generateRecoveryCodes(8);

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM user_mfa_credentials WHERE user_id = ? FOR UPDATE`,
      [userId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'No pending MFA enrollment found. Start enrollment first.', 'MFA_ENROLLMENT_NOT_FOUND');
    }
    const cred = rows[0];
    if (cred.status === 'enabled') {
      throw new AppError(409, 'MFA is already enabled for this account.', 'MFA_ALREADY_ENABLED');
    }
    if (cred.status !== 'pending_enrollment') {
      throw new AppError(409, 'MFA enrollment must be restarted.', 'INVALID_STATUS_TRANSITION');
    }

    const secret = decryptSecret(cred.secret_ciphertext, cred.secret_iv, cred.secret_auth_tag);
    const check = verifyTotpCode(secret, code, { lastVerifiedStep: cred.last_verified_step });
    if (!check.valid) {
      throw new AppError(400, 'Invalid authenticator verification code.', 'INVALID_MFA_CODE');
    }

    await conn.execute(
      `UPDATE user_mfa_credentials
       SET status = 'enabled', enrolled_at = NOW(), last_verified_step = ?
       WHERE user_id = ?`,
      [check.matchedStep, userId]
    );
    await conn.execute(`UPDATE users SET mfa_enabled = 1 WHERE id = ?`, [userId]);

    await conn.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id = ?`, [userId]);
    for (const rc of recoveryCodes) {
      await conn.execute(
        `INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)`,
        [userId, hashRecoveryCode(userId, rc)]
      );
    }

    await logAuditEvent(
      {
        userId,
        action: 'update',
        tableName: 'user_mfa_credentials',
        recordId: userId,
        newValue: { status: 'enabled', recovery_codes_generated: recoveryCodes.length, ...requestMeta },
        reason: 'Completed TOTP MFA enrollment and generated hashed recovery codes',
      },
      conn
    );
  });

  return {
    mfa_enabled: true,
    recovery_codes: recoveryCodes,
  };
}

async function regenerateRecoveryCodes({ userId, totpCode, requestMeta = {} }) {
  const recoveryCodes = generateRecoveryCodes(8);

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM user_mfa_credentials WHERE user_id = ? FOR UPDATE`,
      [userId]
    );
    if (rows.length === 0 || rows[0].status !== 'enabled') {
      throw new AppError(409, 'MFA must be enabled before regenerating recovery codes.', 'MFA_NOT_ENABLED');
    }
    const cred = rows[0];
    const secret = decryptSecret(cred.secret_ciphertext, cred.secret_iv, cred.secret_auth_tag);
    const check = verifyTotpCode(secret, totpCode, { lastVerifiedStep: cred.last_verified_step });
    if (!check.valid) {
      const msg =
        check.reason === 'TOTP_REPLAYED'
          ? 'This authenticator code was already used. Wait for the next 30-second code.'
          : 'Invalid authenticator code.';
      throw new AppError(401, msg, check.reason === 'TOTP_REPLAYED' ? 'TOTP_REPLAYED' : 'INVALID_MFA_CODE');
    }

    await conn.execute(`UPDATE user_mfa_credentials SET last_verified_step = ? WHERE user_id = ?`, [
      check.matchedStep,
      userId,
    ]);
    await conn.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id = ?`, [userId]);
    for (const rc of recoveryCodes) {
      await conn.execute(
        `INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)`,
        [userId, hashRecoveryCode(userId, rc)]
      );
    }

    await logAuditEvent(
      {
        userId,
        action: 'update',
        tableName: 'user_mfa_recovery_codes',
        recordId: userId,
        newValue: { recovery_codes_regenerated: recoveryCodes.length, ...requestMeta },
        reason: 'Regenerated single-use MFA recovery codes',
      },
      conn
    );
  });

  return { recovery_codes: recoveryCodes };
}

async function assertExecutiveApproverTx(conn, actorId) {
  const [rows] = await conn.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'managing_director' AND r.role_category = 'executive'
     INNER JOIN role_permissions rp ON rp.role_id = r.id
     INNER JOIN permissions p ON p.id = rp.permission_id AND p.permission_code = 'approvals.executive'
     LEFT JOIN user_permission_denies upd ON upd.user_id = u.id AND upd.permission_id = p.id AND upd.is_active = 1
       AND (upd.valid_until IS NULL OR upd.valid_until >= NOW())
     WHERE u.id = ? AND u.is_active = 1
       AND (u.account_status IS NULL OR u.account_status = 'active')
       AND (u.access_expires_at IS NULL OR u.access_expires_at > NOW())
       AND upd.id IS NULL
     LIMIT 1`,
    [actorId]
  );
  if (rows.length === 0) {
    throw new AppError(
      403,
      'An independent active Managing Director with approvals.executive permission is required to approve or reject MFA reset requests.',
      'EXECUTIVE_APPROVAL_REQUIRED'
    );
  }
}

async function listMfaResetRequests({ status = null, targetUserId = null } = {}) {
  const where = ['1=1'];
  const params = [];
  if (status) {
    where.push('mrr.status = ?');
    params.push(status);
  }
  if (targetUserId) {
    where.push('mrr.target_user_id = ?');
    params.push(targetUserId);
  }
  const [rows] = await pool.execute(
    `SELECT mrr.*,
            tu.full_name AS target_name, tu.email AS target_email,
            ru.full_name AS requester_name,
            au.full_name AS approver_name,
            eu.full_name AS executor_name
     FROM mfa_reset_requests mrr
     INNER JOIN users tu ON tu.id = mrr.target_user_id
     INNER JOIN users ru ON ru.id = mrr.requested_by
     LEFT JOIN users au ON au.id = mrr.approved_by
     LEFT JOIN users eu ON eu.id = mrr.executed_by
     WHERE ${where.join(' AND ')}
     ORDER BY mrr.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function createMfaResetRequest({ targetUserId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'A documented MFA reset reason (5+ characters) is required.', 'VALIDATION_ERROR');
  }
  if (Number(targetUserId) === Number(actorId)) {
    throw new AppError(403, 'Users cannot request an administrative MFA reset on their own account.', 'SELF_MFA_RESET_FORBIDDEN');
  }

  const requestNo = `MFR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const reqId = await withTransaction(async (conn) => {
    const [uRows] = await conn.execute(`SELECT id, email, full_name FROM users WHERE id = ? LIMIT 1`, [targetUserId]);
    if (uRows.length === 0) throw new AppError(404, 'Target user not found.', 'USER_NOT_FOUND');

    const [ins] = await conn.execute(
      `INSERT INTO mfa_reset_requests
         (request_no, target_user_id, requested_by, reason, status, expires_at)
       VALUES (?, ?, ?, ?, 'pending', DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
      [requestNo, targetUserId, actorId, String(reason).trim().slice(0, 255)]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'mfa_reset_requests',
        recordId: ins.insertId,
        newValue: { request_no: requestNo, target_user_id: targetUserId, status: 'pending', ...requestMeta },
        reason: `Submitted MFA reset request ${requestNo} for user #${targetUserId}: ${String(reason).trim()}`,
      },
      conn
    );
    return ins.insertId;
  });

  const [rows] = await pool.execute(`SELECT * FROM mfa_reset_requests WHERE id = ? LIMIT 1`, [reqId]);
  return rows[0];
}

async function approveMfaResetRequest({ requestId, decisionReason = null, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    await assertExecutiveApproverTx(conn, actorId);

    const [rows] = await conn.execute(
      `SELECT *, (expires_at <= NOW()) AS is_expired FROM mfa_reset_requests WHERE id = ? FOR UPDATE`,
      [requestId]
    );
    if (rows.length === 0) throw new AppError(404, 'MFA reset request not found.', 'MFA_RESET_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending') {
      throw new AppError(409, `Cannot approve an MFA reset request in "${reqRow.status}" status.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(reqRow.is_expired) === 1) {
      throw new AppError(409, 'MFA reset request has expired.', 'MFA_RESET_EXPIRED');
    }
    if (Number(reqRow.requested_by) === Number(actorId) || Number(reqRow.target_user_id) === Number(actorId)) {
      throw new AppError(403, 'Requester and target user cannot approve their own MFA reset request.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const cleanReason = decisionReason ? String(decisionReason).trim().slice(0, 500) : 'Approved by independent Managing Director';
    await conn.execute(
      `UPDATE mfa_reset_requests
       SET status = 'approved', approved_by = ?, approved_at = NOW(), decision_reason = ?
       WHERE id = ?`,
      [actorId, cleanReason, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'mfa_reset_requests',
        recordId: requestId,
        oldValue: { status: reqRow.status },
        newValue: { status: 'approved', approved_by: actorId, decision_reason: cleanReason, ...requestMeta },
        reason: `Executive approved MFA reset request ${reqRow.request_no}`,
      },
      conn
    );
  });

  const [rows] = await pool.execute(`SELECT * FROM mfa_reset_requests WHERE id = ? LIMIT 1`, [requestId]);
  return rows[0];
}

async function rejectMfaResetRequest({ requestId, decisionReason, actorId, requestMeta = {} }) {
  if (!decisionReason || String(decisionReason).trim().length < 3) {
    throw new AppError(400, 'A mandatory rejection reason (3+ characters) is required.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    await assertExecutiveApproverTx(conn, actorId);

    const [rows] = await conn.execute(`SELECT * FROM mfa_reset_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'MFA reset request not found.', 'MFA_RESET_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending') {
      throw new AppError(409, `Cannot reject an MFA reset request in "${reqRow.status}" status.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(reqRow.requested_by) === Number(actorId) || Number(reqRow.target_user_id) === Number(actorId)) {
      throw new AppError(403, 'Requester and target user cannot decide their own MFA reset request.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const cleanReason = String(decisionReason).trim().slice(0, 500);
    await conn.execute(
      `UPDATE mfa_reset_requests
       SET status = 'rejected', approved_by = ?, approved_at = NOW(), decision_reason = ?
       WHERE id = ?`,
      [actorId, cleanReason, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'mfa_reset_requests',
        recordId: requestId,
        oldValue: { status: reqRow.status },
        newValue: { status: 'rejected', approved_by: actorId, decision_reason: cleanReason, ...requestMeta },
        reason: `Executive rejected MFA reset request ${reqRow.request_no}: ${cleanReason}`,
      },
      conn
    );
  });

  const [rows] = await pool.execute(`SELECT * FROM mfa_reset_requests WHERE id = ? LIMIT 1`, [requestId]);
  return rows[0];
}

async function cancelMfaResetRequest({ requestId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'A mandatory cancellation reason (3+ characters) is required.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM mfa_reset_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'MFA reset request not found.', 'MFA_RESET_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending') {
      throw new AppError(409, `Cannot cancel an MFA reset request in "${reqRow.status}" status.`, 'INVALID_STATUS_TRANSITION');
    }

    const cleanReason = String(reason).trim().slice(0, 255);
    await conn.execute(
      `UPDATE mfa_reset_requests
       SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW(), cancellation_reason = ?
       WHERE id = ?`,
      [actorId, cleanReason, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'mfa_reset_requests',
        recordId: requestId,
        oldValue: { status: reqRow.status },
        newValue: { status: 'cancelled', cancelled_by: actorId, cancellation_reason: cleanReason, ...requestMeta },
        reason: `Cancelled MFA reset request ${reqRow.request_no}: ${cleanReason}`,
      },
      conn
    );
  });

  const [rows] = await pool.execute(`SELECT * FROM mfa_reset_requests WHERE id = ? LIMIT 1`, [requestId]);
  return rows[0];
}

async function executeMfaResetRequest({ requestId, actorId, requestMeta = {} }) {
  let targetUserId;
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT *, (expires_at <= NOW()) AS is_expired FROM mfa_reset_requests WHERE id = ? FOR UPDATE`,
      [requestId]
    );
    if (rows.length === 0) throw new AppError(404, 'MFA reset request not found.', 'MFA_RESET_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status === 'executed') {
      throw new AppError(409, 'MFA reset request has already been executed.', 'MFA_RESET_ALREADY_EXECUTED');
    }
    if (reqRow.status !== 'approved') {
      throw new AppError(409, `MFA reset request must be approved before execution (status: "${reqRow.status}").`, 'EXECUTIVE_APPROVAL_REQUIRED');
    }
    if (Number(reqRow.is_expired) === 1) {
      throw new AppError(409, 'MFA reset approval has expired.', 'MFA_RESET_EXPIRED');
    }
    if (!reqRow.approved_by || Number(reqRow.approved_by) === Number(reqRow.requested_by)) {
      throw new AppError(403, 'Independent executive approval is required.', 'SELF_APPROVAL_FORBIDDEN');
    }
    await assertExecutiveApproverTx(conn, reqRow.approved_by);

    targetUserId = Number(reqRow.target_user_id);
    const [uRows] = await conn.execute(`SELECT id FROM users WHERE id = ? FOR UPDATE`, [targetUserId]);
    if (uRows.length === 0) throw new AppError(404, 'Target user not found.', 'USER_NOT_FOUND');

    await conn.execute(
      `UPDATE user_mfa_credentials
       SET status = 'disabled', disabled_at = NOW(), disabled_by = ?, reset_reason = ?, last_verified_step = NULL
       WHERE user_id = ?`,
      [actorId, reqRow.reason, targetUserId]
    );
    await conn.execute(`DELETE FROM user_mfa_recovery_codes WHERE user_id = ?`, [targetUserId]);
    await conn.execute(`UPDATE users SET mfa_enabled = 0, token_version = token_version + 1 WHERE id = ?`, [targetUserId]);
    await conn.execute(
      `UPDATE user_sessions SET status = 'revoked', revoked_at = NOW() WHERE user_id = ? AND status = 'active'`,
      [targetUserId]
    );
    await conn.execute(
      `UPDATE mfa_challenges SET status = 'expired' WHERE user_id = ? AND status = 'pending'`,
      [targetUserId]
    );
    await conn.execute(
      `UPDATE mfa_reset_requests SET status = 'executed', executed_by = ?, executed_at = NOW() WHERE id = ?`,
      [actorId, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'user_mfa_credentials',
        recordId: targetUserId,
        newValue: {
          request_no: reqRow.request_no,
          target_user_id: targetUserId,
          requested_by: Number(reqRow.requested_by),
          approved_by: Number(reqRow.approved_by),
          status: 'disabled',
          ...requestMeta,
        },
        reason: `Executed executive-approved MFA reset ${reqRow.request_no} for user #${targetUserId}`,
      },
      conn
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'mfa_reset_requests',
        recordId: requestId,
        oldValue: { status: 'approved' },
        newValue: { status: 'executed', executed_by: actorId, ...requestMeta },
        reason: `Marked MFA reset request ${reqRow.request_no} executed`,
      },
      conn
    );
  });

  return { request_id: Number(requestId), user_id: targetUserId, mfa_enabled: false, status: 'executed' };
}

async function adminResetUserMfa() {
  throw new AppError(
    403,
    'Unilateral administrative MFA reset is disabled. Submit an MFA reset request for independent executive approval.',
    'MFA_RESET_TWO_PERSON_REQUIRED'
  );
}

async function createChallenge({
  userId,
  purpose,
  entityTable = null,
  entityId = null,
  intendedAction = null,
  ttlSeconds = env.mfa.challengeTtlSeconds,
}) {
  const challengeToken = crypto.randomBytes(32).toString('hex');
  await pool.execute(
    `INSERT INTO mfa_challenges
       (challenge_token, user_id, purpose, entity_table, entity_id, intended_action, status, attempts, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, DATE_ADD(NOW(), INTERVAL ? SECOND))`,
    [challengeToken, userId, purpose, entityTable, entityId, intendedAction, Math.max(30, Number(ttlSeconds) || 300)]
  );
  return {
    challenge_token: challengeToken,
    purpose,
    expires_in_seconds: Math.max(30, Number(ttlSeconds) || 300),
  };
}

async function recordFailedChallengeAttempt(challengeId, currentAttempts) {
  const nextAttempts = Number(currentAttempts || 0) + 1;
  const nextStatus = nextAttempts >= MAX_CHALLENGE_ATTEMPTS ? 'failed' : 'pending';
  await pool.execute(
    `UPDATE mfa_challenges SET attempts = ?, status = ? WHERE id = ?`,
    [nextAttempts, nextStatus, challengeId]
  );
}

/**
 * Verifies and atomically consumes an MFA challenge (TOTP or single-use recovery code)
 * inside an existing DB transaction.
 */
async function verifyAndConsumeChallengeTx(
  conn,
  {
    challengeToken,
    totpCode = null,
    recoveryCode = null,
    userId = null,
    purpose,
    entityTable = null,
    entityId = null,
    intendedAction = null,
    requestMeta = {},
  }
) {
  if (!challengeToken || typeof challengeToken !== 'string') {
    throw new AppError(401, 'A valid MFA challenge_token is required.', 'MFA_CHALLENGE_REQUIRED');
  }

  const [cRows] = await conn.execute(
    `SELECT *, (expires_at <= NOW()) AS is_expired FROM mfa_challenges WHERE challenge_token = ? FOR UPDATE`,
    [challengeToken.trim()]
  );
  if (cRows.length === 0) {
    throw new AppError(401, 'Invalid MFA challenge.', 'MFA_CHALLENGE_INVALID');
  }
  const ch = cRows[0];

  if (userId !== null && Number(ch.user_id) !== Number(userId)) {
    throw new AppError(403, 'MFA challenge does not belong to the authenticated user.', 'MFA_CHALLENGE_MISMATCH');
  }
  if (ch.purpose !== purpose) {
    throw new AppError(403, 'MFA challenge purpose mismatch.', 'MFA_CHALLENGE_MISMATCH');
  }
  if (entityTable && ch.entity_table !== entityTable) {
    throw new AppError(403, 'MFA challenge target mismatch.', 'MFA_CHALLENGE_MISMATCH');
  }
  if (entityId !== null && Number(ch.entity_id) !== Number(entityId)) {
    throw new AppError(403, 'MFA challenge is bound to a different record.', 'MFA_CHALLENGE_MISMATCH');
  }
  if (intendedAction && ch.intended_action !== intendedAction) {
    throw new AppError(403, 'MFA challenge is bound to a different action.', 'MFA_CHALLENGE_MISMATCH');
  }
  if (ch.status === 'consumed') {
    throw new AppError(409, 'MFA challenge has already been used.', 'MFA_CHALLENGE_USED');
  }
  if (ch.status === 'failed' || Number(ch.attempts) >= MAX_CHALLENGE_ATTEMPTS) {
    throw new AppError(429, 'MFA challenge locked after too many failed attempts.', 'MFA_TOO_MANY_ATTEMPTS');
  }
  if (ch.status !== 'pending') {
    throw new AppError(401, 'MFA challenge is no longer valid.', 'MFA_CHALLENGE_INVALID');
  }
  if (Number(ch.is_expired) === 1) {
    const err = new AppError(401, 'MFA challenge has expired. Request a new challenge.', 'MFA_CHALLENGE_EXPIRED');
    err._mfaChallengeExpired = { id: ch.id };
    throw err;
  }

  const targetUserId = Number(ch.user_id);
  const [credRows] = await conn.execute(
    `SELECT * FROM user_mfa_credentials WHERE user_id = ? FOR UPDATE`,
    [targetUserId]
  );
  if (credRows.length === 0 || credRows[0].status !== 'enabled') {
    throw new AppError(403, 'MFA enrollment must be completed before verification.', 'MFA_ENROLLMENT_REQUIRED');
  }
  const cred = credRows[0];

  let verifiedVia = null;
  if (totpCode !== null && totpCode !== undefined && String(totpCode).trim() !== '') {
    const secret = decryptSecret(cred.secret_ciphertext, cred.secret_iv, cred.secret_auth_tag);
    const check = verifyTotpCode(secret, totpCode, { lastVerifiedStep: cred.last_verified_step });
    if (!check.valid) {
      const code = check.reason === 'TOTP_REPLAYED' ? 'TOTP_REPLAYED' : 'INVALID_MFA_CODE';
      const msg =
        check.reason === 'TOTP_REPLAYED'
          ? 'This authenticator code has already been used. Wait for the next code.'
          : 'Invalid authenticator verification code.';
      const err = new AppError(401, msg, code);
      err._mfaChallengeFailure = { id: ch.id, attempts: ch.attempts };
      throw err;
    }
    await conn.execute(`UPDATE user_mfa_credentials SET last_verified_step = ? WHERE user_id = ?`, [
      check.matchedStep,
      targetUserId,
    ]);
    verifiedVia = 'totp';
  } else if (recoveryCode !== null && recoveryCode !== undefined && String(recoveryCode).trim() !== '') {
    const codeHash = hashRecoveryCode(targetUserId, recoveryCode);
    const [rcRows] = await conn.execute(
      `SELECT id FROM user_mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL FOR UPDATE`,
      [targetUserId, codeHash]
    );
    if (rcRows.length === 0) {
      const err = new AppError(401, 'Invalid or already used MFA recovery code.', 'INVALID_RECOVERY_CODE');
      err._mfaChallengeFailure = { id: ch.id, attempts: ch.attempts };
      throw err;
    }
    const [updRc] = await conn.execute(
      `UPDATE user_mfa_recovery_codes SET used_at = NOW(), used_ip = ? WHERE id = ? AND used_at IS NULL`,
      [requestMeta.ip || null, rcRows[0].id]
    );
    if (updRc.affectedRows !== 1) {
      throw new AppError(409, 'Recovery code was already consumed.', 'INVALID_RECOVERY_CODE');
    }
    await logAuditEvent(
      {
        userId: targetUserId,
        action: 'update',
        tableName: 'user_mfa_recovery_codes',
        recordId: rcRows[0].id,
        newValue: { purpose, entity_table: entityTable, entity_id: entityId, ...requestMeta },
        reason: `Consumed single-use MFA recovery code for ${purpose}`,
      },
      conn
    );
    verifiedVia = 'recovery_code';
  } else {
    throw new AppError(400, 'An authenticator totp_code or recovery_code is required.', 'MFA_CODE_REQUIRED');
  }

  await conn.execute(
    `UPDATE mfa_challenges SET status = 'consumed', verified_at = NOW(), consumed_at = NOW() WHERE id = ?`,
    [ch.id]
  );

  return {
    userId: targetUserId,
    challengeId: Number(ch.id),
    verifiedVia,
  };
}

async function persistPostRollbackChallengeOutcome(err) {
  if (!err) return;
  if (err._mfaChallengeFailure) {
    await recordFailedChallengeAttempt(err._mfaChallengeFailure.id, err._mfaChallengeFailure.attempts);
  } else if (err._mfaChallengeExpired) {
    await pool.execute(`UPDATE mfa_challenges SET status = 'expired' WHERE id = ?`, [err._mfaChallengeExpired.id]);
  }
}

module.exports = {
  generateBase32Secret,
  computeTotp,
  verifyTotpCode,
  encryptSecret,
  decryptSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
  getUserMfaStatus,
  beginTotpEnrollment,
  confirmTotpEnrollment,
  regenerateRecoveryCodes,
  adminResetUserMfa,
  listMfaResetRequests,
  createMfaResetRequest,
  approveMfaResetRequest,
  rejectMfaResetRequest,
  cancelMfaResetRequest,
  executeMfaResetRequest,
  createChallenge,
  verifyAndConsumeChallengeTx,
  persistPostRollbackChallengeOutcome,
};
