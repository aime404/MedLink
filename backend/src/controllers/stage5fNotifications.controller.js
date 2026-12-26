const svc = require('../services/stage5fNotifications.service');
const { AppError } = require('../middleware/error.middleware');

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function listMyNotifications(req, res, next) {
  try {
    const data = await svc.listMyNotifications({
      userId: req.user.id,
      category: req.query.category || null,
      isRead: req.query.is_read,
      from: req.query.from || null,
      to: req.query.to || null,
      page: parsePositiveInt(req.query.page) || 1,
      limit: parsePositiveInt(req.query.limit) || 25,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function markAsRead(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) throw new AppError(400, 'Invalid notification ID.', 'VALIDATION_ERROR');
    const data = await svc.markNotificationAsRead({ notificationId: id, userId: req.user.id });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function markAllAsRead(req, res, next) {
  try {
    const data = await svc.markAllNotificationsAsRead({ userId: req.user.id });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getMyPreferences(req, res, next) {
  try {
    const data = await svc.getMyPreferences({ userId: req.user.id });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function updateMyPreference(req, res, next) {
  try {
    const data = await svc.updateMyPreference({
      userId: req.user.id,
      category: req.body?.category,
      inAppEnabled: req.body?.in_app_enabled !== false,
      emailEnabled: Boolean(req.body?.email_enabled),
      smsEnabled: Boolean(req.body?.sms_enabled),
      reminderHoursBefore: req.body?.reminder_hours_before || 24,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listProviders(req, res, next) {
  try {
    return res.status(200).json({ success: true, data: await svc.listProviders() });
  } catch (err) { return next(err); }
}

async function updateProviderConfig(req, res, next) {
  try {
    const data = await svc.updateProviderConfig({
      channel: req.body?.channel,
      providerName: req.body?.provider_name || 'mock',
      isEnabled: Boolean(req.body?.is_enabled),
      senderIdentity: req.body?.sender_identity,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listDeliveries(req, res, next) {
  try {
    const data = await svc.listDeliveries({ status: req.query.status || null, channel: req.query.channel || null });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function retryDelivery(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) throw new AppError(400, 'Invalid delivery ID.', 'VALIDATION_ERROR');
    const data = await svc.manualRetryDelivery({ deliveryId: id, actorId: req.user.id, requestMeta: extractRequestMeta(req) });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listJobs(req, res, next) {
  try {
    return res.status(200).json({ success: true, data: await svc.listJobs() });
  } catch (err) { return next(err); }
}

async function triggerJob(req, res, next) {
  try {
    const jobCode = String(req.params.jobCode || '').trim();
    if (!jobCode) throw new AppError(400, 'jobCode is required.', 'VALIDATION_ERROR');
    const data = await svc.runJobWithLock(jobCode, { actorId: req.user.id });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

module.exports = {
  listMyNotifications,
  markAsRead,
  markAllAsRead,
  getMyPreferences,
  updateMyPreference,
  listProviders,
  updateProviderConfig,
  listDeliveries,
  retryDelivery,
  listJobs,
  triggerJob,
};
