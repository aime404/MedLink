const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function sanitizeString(value, { maxLength = 255, trim = true } = {}) {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = trim ? value.trim() : value;
  if (cleaned.length > maxLength) {
    return null;
  }
  return cleaned;
}

function validateEmail(value) {
  const cleaned = sanitizeString(value, { maxLength: 120 });
  if (!cleaned || !EMAIL_REGEX.test(cleaned)) {
    return null;
  }
  return cleaned.toLowerCase();
}

function validatePasswordInput(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    return null;
  }
  return value;
}

function validateStrongPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    return {
      valid: false,
      message: 'Password must be between 8 and 128 characters.',
    };
  }
  const hasLetter = /[A-Za-z]/.test(value);
  const hasNumber = /\d/.test(value);
  if (!hasLetter || !hasNumber) {
    return {
      valid: false,
      message: 'Password must include at least one letter and one number.',
    };
  }
  return { valid: true };
}

function parsePositiveInt(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    return null;
  }
  return num;
}

function validateEnum(value, allowedValues) {
  if (typeof value !== 'string' || !allowedValues.includes(value)) {
    return null;
  }
  return value;
}

function validatePagination(query = {}, { defaultLimit = 20, maxLimit = 100 } = {}) {
  const page = parsePositiveInt(query.page) || 1;
  const rawLimit = parsePositiveInt(query.limit) || defaultLimit;
  const limit = Math.min(rawLimit, maxLimit);
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function validateDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_REGEX.test(value.trim())) {
    return null;
  }
  const cleaned = value.trim();
  const [year, month, day] = cleaned.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(date.getTime()) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return cleaned;
}

function validateDateRange(rawFrom, rawTo) {
  let from = null;
  let to = null;

  if (rawFrom !== undefined && rawFrom !== null && String(rawFrom).trim() !== '') {
    from = validateDate(String(rawFrom));
    if (!from) {
      return { valid: false, message: 'Invalid "from" date. Expected YYYY-MM-DD.' };
    }
  }

  if (rawTo !== undefined && rawTo !== null && String(rawTo).trim() !== '') {
    to = validateDate(String(rawTo));
    if (!to) {
      return { valid: false, message: 'Invalid "to" date. Expected YYYY-MM-DD.' };
    }
  }

  if (from && to && from > to) {
    return { valid: false, message: '"from" date cannot be after "to" date.' };
  }

  return { valid: true, from, to };
}

function parseBoolean(value) {
  if (typeof value === 'boolean') {
    return value;
  }
  if (value === 1 || value === '1' || value === 'true') {
    return true;
  }
  if (value === 0 || value === '0' || value === 'false') {
    return false;
  }
  return null;
}

function parsePositiveIntArray(value, { allowEmpty = false } = {}) {
  if (!Array.isArray(value)) {
    return null;
  }
  if (!allowEmpty && value.length === 0) {
    return null;
  }
  const unique = [];
  const seen = new Set();
  for (const item of value) {
    const parsed = parsePositiveInt(item);
    if (!parsed) {
      return null;
    }
    if (!seen.has(parsed)) {
      seen.add(parsed);
      unique.push(parsed);
    }
  }
  return unique;
}

/**
 * Escapes SQL LIKE wildcards (%, _, \) so user-supplied search terms match literally.
 */
function escapeLikePattern(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).replace(/[\\%_]/g, '\\$&');
}

module.exports = {
  sanitizeString,
  validateEmail,
  validatePasswordInput,
  validateStrongPassword,
  parsePositiveInt,
  validateEnum,
  validatePagination,
  validateDate,
  validateDateRange,
  parseBoolean,
  parsePositiveIntArray,
  escapeLikePattern,
};
