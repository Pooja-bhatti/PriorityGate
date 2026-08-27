'use strict';

/**
 * Base error class for all ATS-specific errors.
 */
class ATSError extends Error {
  constructor(message, code = 'ATS_ERROR') {
    super(message);
    this.name = 'ATSError';
    this.code = code;
  }
}

/**
 * Thrown when a policy configuration is invalid or fails validation.
 */
class PolicyValidationError extends ATSError {
  constructor(message, details = {}) {
    super(message, 'POLICY_VALIDATION_ERROR');
    this.name = 'PolicyValidationError';
    this.details = details;
  }
}

/**
 * Thrown when Redis connectivity is lost or a Redis operation fails.
 */
class RedisConnectionError extends ATSError {
  constructor(message) {
    super(message, 'REDIS_CONNECTION_ERROR');
    this.name = 'RedisConnectionError';
  }
}

/**
 * Thrown when a request token is missing, malformed, or invalid.
 */
class TokenParseError extends ATSError {
  constructor(message) {
    super(message, 'TOKEN_PARSE_ERROR');
    this.name = 'TokenParseError';
  }
}

/**
 * Thrown when a configuration value is invalid or missing.
 */
class ConfigurationError extends ATSError {
  constructor(message, key) {
    super(message, 'CONFIGURATION_ERROR');
    this.name = 'ConfigurationError';
    this.key = key;
  }
}

module.exports = {
  ATSError,
  PolicyValidationError,
  RedisConnectionError,
  TokenParseError,
  ConfigurationError,
};
