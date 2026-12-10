/** The bounded JSON Schema subset used by the dependency-free MCP catalog. */
export function validateArguments(value, schema = {}, path = 'arguments', depth = 0) {
  const fail = (detail) => { const error = new Error(`${path} ${detail}`); error.code = -32602; throw error; };
  if (depth > 24) fail('is nested too deeply.');
  if (schema.enum && !schema.enum.includes(value)) fail(`must be one of ${schema.enum.join(', ')}.`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('must be an object.');
    for (const key of schema.required || []) if (value[key] === undefined) fail(`requires ${key}.`);
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) fail('contains an invalid property.');
      const child = schema.properties?.[key];
      if (!child && schema.additionalProperties === false) fail(`does not support ${key}.`);
      validateArguments(item, child || {}, `${path}.${key}`, depth + 1);
    }
  } else if (schema.type === 'array' || (!schema.type && Array.isArray(value))) {
    if (!Array.isArray(value)) fail('must be an array.');
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? 10000)) fail('has an invalid item count.');
    value.forEach((item, index) => validateArguments(item, schema.items || {}, `${path}[${index}]`, depth + 1));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength ?? 0) || value.length > (schema.maxLength ?? 4194304)) fail('must be a bounded string.');
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) fail(`must be a ${schema.type}.`);
    if (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity)) fail('is out of range.');
  } else if (schema.type === 'boolean' && typeof value !== 'boolean') fail('must be a boolean.');
  else if (!schema.type && value && typeof value === 'object') validateArguments(value, { type: 'object' }, path, depth);
}
