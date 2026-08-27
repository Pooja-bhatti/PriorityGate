'use strict';

const { PolicyValidationError } = require('../shared/errors');

/**
 * PolicyValidator — Validates incoming policy update payloads.
 *
 * Policies arrive from two sources:
 *   1. Admin REST API  (POST /admin/policy)
 *   2. Redis Pub/Sub   (ats:policy:update channel)
 *
 * Both paths run the same validation before the policy is applied or
 * broadcast, ensuring invalid configs can never enter the live system.
 *
 * Validated fields (all optional — only present fields are validated):
 *
 *   shedThreshold   — float [0.0, 1.0]
 *   userTiers       — object whose values are floats [0.0, 1.0]
 *   defaultUserTier — string (must exist as a key in userTiers if both given)
 *   weights         — object with optional keys: userTier, taskCriticality, endpointCost
 *                     each in [0.0, 1.0]
 *   retryAfterSeconds — integer [1, 120]
 *   auditBandwidthLimit — integer [1, 1000]
 *
 * An empty object `{}` is VALID (no-op policy update).
 * A non-object or null is always INVALID.
 */
class PolicyValidator {
  /**
   * Validate a policy payload object.
   *
   * @param {*} payload — The raw parsed policy payload (from JSON body or Redis message).
   * @returns {{ valid: boolean, errors: string[] }}
   *   - valid: true if no validation errors found
   *   - errors: array of human-readable error messages (empty when valid)
   */
  validate(payload) {
    const errors = [];

    // Must be a plain object (not array, not null, not primitive)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      errors.push('Policy payload must be a plain JSON object');
      return { valid: false, errors };
    }

    // ── shedThreshold ──────────────────────────────────────────
    if ('shedThreshold' in payload) {
      const v = payload.shedThreshold;
      if (typeof v !== 'number' || isNaN(v) || v < 0 || v > 1) {
        errors.push(`shedThreshold must be a number in [0, 1], got ${JSON.stringify(v)}`);
      }
    }

    // ── userTiers ──────────────────────────────────────────────
    if ('userTiers' in payload) {
      const tiers = payload.userTiers;
      if (typeof tiers !== 'object' || tiers === null || Array.isArray(tiers)) {
        errors.push('userTiers must be a plain object mapping tier names to numeric weights');
      } else {
        for (const [key, value] of Object.entries(tiers)) {
          if (typeof value !== 'number' || isNaN(value) || value < 0 || value > 1) {
            errors.push(`userTiers.${key} must be a number in [0, 1], got ${JSON.stringify(value)}`);
          }
        }
      }
    }

    // ── defaultUserTier ────────────────────────────────────────
    if ('defaultUserTier' in payload) {
      const d = payload.defaultUserTier;
      if (typeof d !== 'string' || d.trim() === '') {
        errors.push('defaultUserTier must be a non-empty string');
      } else if ('userTiers' in payload && typeof payload.userTiers === 'object') {
        // If both userTiers and defaultUserTier are present, default must exist in tiers
        if (!Object.prototype.hasOwnProperty.call(payload.userTiers, d)) {
          errors.push(`defaultUserTier "${d}" must be a key in the provided userTiers object`);
        }
      }
    }

    // ── weights ────────────────────────────────────────────────
    if ('weights' in payload) {
      const w = payload.weights;
      if (typeof w !== 'object' || w === null || Array.isArray(w)) {
        errors.push('weights must be a plain object');
      } else {
        const weightKeys = ['userTier', 'taskCriticality', 'endpointCost'];
        for (const key of weightKeys) {
          if (key in w) {
            const value = w[key];
            if (typeof value !== 'number' || isNaN(value) || value < 0 || value > 1) {
              errors.push(`weights.${key} must be a number in [0, 1], got ${JSON.stringify(value)}`);
            }
          }
        }
        // Warn if unknown weight keys are present (not an error, just ignored)
        for (const key of Object.keys(w)) {
          if (!weightKeys.includes(key)) {
            errors.push(`weights.${key} is not a recognized weight field (allowed: ${weightKeys.join(', ')})`);
          }
        }
      }
    }

    // ── retryAfterSeconds ──────────────────────────────────────
    if ('retryAfterSeconds' in payload) {
      const v = payload.retryAfterSeconds;
      if (!Number.isInteger(v) || v < 1 || v > 120) {
        errors.push(`retryAfterSeconds must be an integer in [1, 120], got ${JSON.stringify(v)}`);
      }
    }

    // ── auditBandwidthLimit ────────────────────────────────────
    if ('auditBandwidthLimit' in payload) {
      const v = payload.auditBandwidthLimit;
      if (!Number.isInteger(v) || v < 1 || v > 1000) {
        errors.push(`auditBandwidthLimit must be an integer in [1, 1000], got ${JSON.stringify(v)}`);
      }
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * Validate and throw PolicyValidationError if invalid.
   * Convenience method for callers that prefer exceptions over result objects.
   *
   * @param {*} payload
   * @throws {PolicyValidationError}
   */
  validateOrThrow(payload) {
    const result = this.validate(payload);
    if (!result.valid) {
      throw new PolicyValidationError(
        `Policy validation failed: ${result.errors.join('; ')}`,
        { errors: result.errors }
      );
    }
  }
}

module.exports = { PolicyValidator };
