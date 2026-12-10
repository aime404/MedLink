const crypto = require('crypto');

function toCents(amount) {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

function fromCents(cents) {
  return Math.round(Number(cents || 0)) / 100;
}

function generateCode(prefix) {
  const yr = new Date().getFullYear();
  const hex = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${yr}-${hex}`;
}

function formatDateOnly(val) {
  if (!val) return null;
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  return String(val).slice(0, 10);
}

module.exports = {
  toCents,
  fromCents,
  generateCode,
  formatDateOnly,
};
