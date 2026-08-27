'use strict';

const { PolicyValidator } = require('../../src/control-plane/policyValidator');
const { PolicyValidationError } = require('../../src/shared/errors');

describe('PolicyValidator', () => {
  let validator;

  beforeEach(() => {
    validator = new PolicyValidator();
  });

  // ─── Non-object payloads ─────────────────────────────────────
  describe('non-object payloads', () => {
    it('should reject null', () => {
      const { valid, errors } = validator.validate(null);
      expect(valid).toBe(false);
      expect(errors[0]).toMatch(/plain JSON object/);
    });

    it('should reject arrays', () => {
      expect(validator.validate([]).valid).toBe(false);
    });

    it('should reject strings', () => {
      expect(validator.validate('policy').valid).toBe(false);
    });

    it('should reject numbers', () => {
      expect(validator.validate(42).valid).toBe(false);
    });
  });

  // ─── Empty object is valid ───────────────────────────────────
  describe('empty and no-op payloads', () => {
    it('should accept an empty object (no-op update)', () => {
      const { valid, errors } = validator.validate({});
      expect(valid).toBe(true);
      expect(errors).toHaveLength(0);
    });
  });

  // ─── shedThreshold ────────────────────────────────────────────
  describe('shedThreshold', () => {
    it('should accept 0.0', () => expect(validator.validate({ shedThreshold: 0.0 }).valid).toBe(true));
    it('should accept 0.5', () => expect(validator.validate({ shedThreshold: 0.5 }).valid).toBe(true));
    it('should accept 1.0', () => expect(validator.validate({ shedThreshold: 1.0 }).valid).toBe(true));
    it('should reject -0.1', () => expect(validator.validate({ shedThreshold: -0.1 }).valid).toBe(false));
    it('should reject 1.1', () => expect(validator.validate({ shedThreshold: 1.1 }).valid).toBe(false));
    it('should reject string', () => expect(validator.validate({ shedThreshold: '0.5' }).valid).toBe(false));
    it('should reject NaN', () => expect(validator.validate({ shedThreshold: NaN }).valid).toBe(false));
  });

  // ─── userTiers ────────────────────────────────────────────────
  describe('userTiers', () => {
    it('should accept valid tier map', () => {
      expect(validator.validate({ userTiers: { premium: 1.0, standard: 0.5, guest: 0.1 } }).valid).toBe(true);
    });

    it('should reject non-object userTiers', () => {
      expect(validator.validate({ userTiers: 'premium' }).valid).toBe(false);
    });

    it('should reject tier value > 1', () => {
      const { valid, errors } = validator.validate({ userTiers: { vip: 1.5 } });
      expect(valid).toBe(false);
      expect(errors[0]).toMatch(/userTiers\.vip/);
    });

    it('should reject tier value < 0', () => {
      expect(validator.validate({ userTiers: { guest: -0.1 } }).valid).toBe(false);
    });

    it('should reject tier value as string', () => {
      expect(validator.validate({ userTiers: { premium: 'high' } }).valid).toBe(false);
    });

    it('should accept new custom tier', () => {
      expect(validator.validate({ userTiers: { enterprise: 0.95, premium: 1.0 } }).valid).toBe(true);
    });
  });

  // ─── defaultUserTier ─────────────────────────────────────────
  describe('defaultUserTier', () => {
    it('should accept a string', () => {
      expect(validator.validate({ defaultUserTier: 'guest' }).valid).toBe(true);
    });

    it('should reject empty string', () => {
      expect(validator.validate({ defaultUserTier: '' }).valid).toBe(false);
    });

    it('should reject non-string', () => {
      expect(validator.validate({ defaultUserTier: 42 }).valid).toBe(false);
    });

    it('should reject defaultUserTier not in provided userTiers', () => {
      const { valid, errors } = validator.validate({
        userTiers: { premium: 1.0 },
        defaultUserTier: 'guest',
      });
      expect(valid).toBe(false);
      expect(errors[0]).toMatch(/"guest" must be a key/);
    });

    it('should accept defaultUserTier that exists in provided userTiers', () => {
      expect(validator.validate({
        userTiers: { premium: 1.0, guest: 0.1 },
        defaultUserTier: 'guest',
      }).valid).toBe(true);
    });

    it('should NOT require userTiers when only defaultUserTier is given', () => {
      // defaultUserTier alone (no userTiers in payload) is valid — tier is already in system
      expect(validator.validate({ defaultUserTier: 'premium' }).valid).toBe(true);
    });
  });

  // ─── weights ─────────────────────────────────────────────────
  describe('weights', () => {
    it('should accept valid weights object', () => {
      expect(validator.validate({
        weights: { userTier: 0.5, taskCriticality: 0.3, endpointCost: 0.2 },
      }).valid).toBe(true);
    });

    it('should accept partial weights update', () => {
      expect(validator.validate({ weights: { userTier: 0.6 } }).valid).toBe(true);
    });

    it('should reject weight > 1', () => {
      expect(validator.validate({ weights: { userTier: 1.1 } }).valid).toBe(false);
    });

    it('should reject weight < 0', () => {
      expect(validator.validate({ weights: { taskCriticality: -0.1 } }).valid).toBe(false);
    });

    it('should report unknown weight key as error', () => {
      const { valid, errors } = validator.validate({ weights: { mystery: 0.5 } });
      expect(valid).toBe(false);
      expect(errors[0]).toMatch(/mystery/);
    });

    it('should reject non-object weights', () => {
      expect(validator.validate({ weights: 0.5 }).valid).toBe(false);
    });
  });

  // ─── retryAfterSeconds ───────────────────────────────────────
  describe('retryAfterSeconds', () => {
    it('should accept integer in range', () => {
      expect(validator.validate({ retryAfterSeconds: 10 }).valid).toBe(true);
    });

    it('should reject 0', () => {
      expect(validator.validate({ retryAfterSeconds: 0 }).valid).toBe(false);
    });

    it('should reject 121', () => {
      expect(validator.validate({ retryAfterSeconds: 121 }).valid).toBe(false);
    });

    it('should reject float', () => {
      expect(validator.validate({ retryAfterSeconds: 2.5 }).valid).toBe(false);
    });
  });

  // ─── auditBandwidthLimit ─────────────────────────────────────
  describe('auditBandwidthLimit', () => {
    it('should accept 10', () => {
      expect(validator.validate({ auditBandwidthLimit: 10 }).valid).toBe(true);
    });

    it('should reject 0', () => {
      expect(validator.validate({ auditBandwidthLimit: 0 }).valid).toBe(false);
    });

    it('should reject 1001', () => {
      expect(validator.validate({ auditBandwidthLimit: 1001 }).valid).toBe(false);
    });

    it('should reject float', () => {
      expect(validator.validate({ auditBandwidthLimit: 5.5 }).valid).toBe(false);
    });
  });

  // ─── Full valid payload ───────────────────────────────────────
  describe('full valid payload', () => {
    it('should accept a complete policy payload', () => {
      const { valid } = validator.validate({
        shedThreshold: 0.35,
        userTiers: { premium: 1.0, enterprise: 0.9, standard: 0.5, guest: 0.1 },
        defaultUserTier: 'guest',
        weights: { userTier: 0.5, taskCriticality: 0.3, endpointCost: 0.2 },
        retryAfterSeconds: 5,
        auditBandwidthLimit: 15,
      });
      expect(valid).toBe(true);
    });
  });

  // ─── validateOrThrow ─────────────────────────────────────────
  describe('validateOrThrow', () => {
    it('should not throw for valid payload', () => {
      expect(() => validator.validateOrThrow({ shedThreshold: 0.4 })).not.toThrow();
    });

    it('should throw PolicyValidationError for invalid payload', () => {
      expect(() => validator.validateOrThrow({ shedThreshold: 2.0 }))
        .toThrow(PolicyValidationError);
    });

    it('should include error details in thrown error', () => {
      try {
        validator.validateOrThrow({ shedThreshold: -1 });
        fail('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(PolicyValidationError);
        expect(err.details.errors.length).toBeGreaterThan(0);
      }
    });
  });
});
