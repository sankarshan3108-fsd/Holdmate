/**
 * zod validation for body / params / query. Parsed (and coerced) values replace the originals.
 */
const { z } = require('zod');
const AppError = require('../utils/AppError');

// Plain-English defaults for zod 4's built-in messages (a schema's own message still wins)
z.config({
  customError(iss) {
    const n = (v) => (v instanceof Date ? v.toISOString() : String(v));
    if (iss.code === 'invalid_type') return iss.input === undefined ? 'This field is required' : `Must be ${iss.expected === 'number' || iss.expected === 'int' ? 'a number' : iss.expected === 'date' ? 'a valid date and time' : `a ${iss.expected}`}`;
    if (iss.code === 'too_small') return iss.origin === 'string' ? `Must be at least ${n(iss.minimum)} characters` : iss.origin === 'array' ? `Add at least ${n(iss.minimum)}` : `Must be at least ${n(iss.minimum)}`;
    if (iss.code === 'too_big') return iss.origin === 'string' ? `Must be at most ${n(iss.maximum)} characters` : iss.origin === 'array' ? `Add at most ${n(iss.maximum)}` : `Must be at most ${n(iss.maximum)}`;
    if (iss.code === 'invalid_value' && Array.isArray(iss.values)) return `Must be one of: ${iss.values.join(', ')}`;
    if (iss.code === 'unrecognized_keys') return `Unexpected field${iss.keys.length === 1 ? '' : 's'}: ${iss.keys.join(', ')}`;
    return undefined;
  }
});

module.exports = (schemas) => (req, res, next) => {
  for (const key of ['params', 'query', 'body']) {
    if (!schemas[key]) continue;
    const result = schemas[key].safeParse(req[key] === undefined ? {} : req[key]);
    if (!result.success) {
      const details = result.error.issues.map((i) => ({ field: i.path.join('.') || key, message: i.message }));
      const first = details[0];
      return next(new AppError(400, `${first.field}: ${first.message}`, 'VALIDATION_ERROR', details));
    }
    if (key === 'query') Object.defineProperty(req, 'query', { value: result.data, writable: true, configurable: true });
    else req[key] = result.data;
  }
  next();
};
