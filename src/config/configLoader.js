'use strict';

const defaults = require('./defaults');
const envSchema = require('./envSchema');
const { ConfigurationError } = require('../shared/errors');

/**
 * Deep-clone a plain object (no functions, no circular refs).
 */
function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Set a nested key on an object using dot-notation path.
 * e.g., setNested(obj, 'weights.userTier', 0.6)
 */
function setNested(obj, path, value) {
  const parts = path.split('.');
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (current[parts[i]] === undefined) {
      current[parts[i]] = {};
    }
    current = current[parts[i]];
  }
  current[parts[parts.length - 1]] = value;
}

/**
 * Parse a single environment variable string into its typed value.
 * Throws ConfigurationError on invalid values.
 */
function parseValue(raw, schema) {
  if (schema.type === 'int') {
    const parsed = parseInt(raw, 10);
    if (Number.isNaN(parsed)) {
      throw new ConfigurationError(
        `${schema.env} must be an integer, got "${raw}"`,
        schema.key
      );
    }
    return parsed;
  }

  if (schema.type === 'float') {
    const parsed = parseFloat(raw);
    if (Number.isNaN(parsed)) {
      throw new ConfigurationError(
        `${schema.env} must be a number, got "${raw}"`,
        schema.key
      );
    }
    return parsed;
  }

  if (schema.type === 'json') {
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new ConfigurationError(
        `${schema.env} must be a valid JSON string, got "${raw}". Error: ${err.message}`,
        schema.key
      );
    }
  }

  // Default: string
  return raw;
}

/**
 * Validate that a parsed value falls within the schema's min/max bounds.
 */
function validateBounds(value, schema) {
  if (schema.min !== undefined && value < schema.min) {
    throw new ConfigurationError(
      `${schema.env} must be >= ${schema.min}, got ${value}`,
      schema.key
    );
  }
  if (schema.max !== undefined && value > schema.max) {
    throw new ConfigurationError(
      `${schema.env} must be <= ${schema.max}, got ${value}`,
      schema.key
    );
  }
}

/**
 * Load configuration by merging defaults with environment variable overrides.
 * Each env var is parsed according to its schema type and validated against
 * min/max bounds. Missing env vars silently fall back to defaults.
 *
 * @param {Object} [envOverrides] — optional object to use instead of process.env (for testing)
 * @returns {Object} Frozen configuration object.
 */
function loadConfig(envOverrides) {
  const env = envOverrides || process.env;
  const config = deepClone(defaults);

  for (const schema of envSchema) {
    const raw = env[schema.env];
    if (raw === undefined || raw === '') {
      continue; // use default
    }

    const value = parseValue(raw, schema);
    validateBounds(value, schema);
    setNested(config, schema.key, value);
  }

  // Cross-field validation
  if (config.degradedLatency >= config.criticalLatency) {
    throw new ConfigurationError(
      `ATS_DEGRADED_LATENCY (${config.degradedLatency}) must be less than ATS_CRITICAL_LATENCY (${config.criticalLatency})`,
      'degradedLatency'
    );
  }

  return Object.freeze(config);
}

module.exports = { loadConfig };
