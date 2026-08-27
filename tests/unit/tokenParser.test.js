'use strict';

const { TokenParser } = require('../../src/data-plane/tokenParser');
const { TokenParseError } = require('../../src/shared/errors');

/**
 * Helper: build a minimal valid JWT with the given payload.
 * We use unverified JWTs (no signature check in ATS).
 */
function makeJWT(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fake_signature`;
}

describe('TokenParser', () => {
  let parser;

  beforeEach(() => {
    parser = new TokenParser();
  });

  // ─── No token ───────────────────────────────────────────────
  describe('missing token', () => {
    it('should return null for undefined header', () => {
      expect(parser.parse(undefined)).toBeNull();
    });

    it('should return null for null header', () => {
      expect(parser.parse(null)).toBeNull();
    });

    it('should return null for empty string', () => {
      expect(parser.parse('')).toBeNull();
    });
  });

  // ─── Invalid format ─────────────────────────────────────────
  describe('malformed tokens', () => {
    it('should throw for non-Bearer scheme', () => {
      expect(() => parser.parse('Basic dXNlcjpwYXNz')).toThrow(TokenParseError);
    });

    it('should throw for empty Bearer token', () => {
      expect(() => parser.parse('Bearer ')).toThrow(TokenParseError);
    });

    it('should throw for JWT with wrong number of parts', () => {
      expect(() => parser.parse('Bearer only.twoparts')).toThrow(TokenParseError);
    });

    it('should throw for JWT with invalid base64 payload', () => {
      expect(() => parser.parse('Bearer header.!!!invalid!!!.sig')).toThrow(TokenParseError);
    });

    it('should throw for JWT with non-JSON payload', () => {
      const badPayload = Buffer.from('not json at all').toString('base64url');
      expect(() => parser.parse(`Bearer header.${badPayload}.sig`)).toThrow(TokenParseError);
    });
  });

  // ─── Valid tokens ───────────────────────────────────────────
  describe('valid tokens', () => {
    it('should extract sub and tier for PREMIUM user', () => {
      const token = makeJWT({ sub: 'user_123', tier: 'premium' });
      const result = parser.parse(`Bearer ${token}`);
      expect(result).toEqual({ sub: 'user_123', tier: 'premium' });
    });

    it('should normalize tier to lowercase', () => {
      const token = makeJWT({ sub: 'user_456', tier: 'STANDARD' });
      const result = parser.parse(`Bearer ${token}`);
      expect(result.tier).toBe('standard');
    });

    it('should default sub to "anonymous" when missing', () => {
      const token = makeJWT({ tier: 'guest' });
      const result = parser.parse(`Bearer ${token}`);
      expect(result.sub).toBe('anonymous');
    });

    it('should default tier to "guest" when missing', () => {
      const token = makeJWT({ sub: 'user_789' });
      const result = parser.parse(`Bearer ${token}`);
      expect(result.tier).toBe('guest');
    });

    it('should handle extra JWT payload fields without error', () => {
      const token = makeJWT({ sub: 'u1', tier: 'premium', iat: 1720000000, exp: 9999999999, custom: 'data' });
      const result = parser.parse(`Bearer ${token}`);
      expect(result.sub).toBe('u1');
      expect(result.tier).toBe('premium');
    });
  });

  // ─── Fast-abort under CRITICAL load ─────────────────────────
  describe('fast-abort (isCritical=true)', () => {
    it('should return null immediately when isCritical=true, even with valid token', () => {
      const token = makeJWT({ sub: 'user_123', tier: 'premium' });
      const result = parser.parse(`Bearer ${token}`, true);
      expect(result).toBeNull();
    });

    it('should return null for any input when isCritical=true', () => {
      expect(parser.parse('Bearer bad.token.here', true)).toBeNull();
      expect(parser.parse('Basic abc', true)).toBeNull();
      expect(parser.parse(undefined, true)).toBeNull();
    });
  });

  // ─── Token expiry ───────────────────────────────────────────
  describe('expiry checking (opt-in)', () => {
    it('should NOT check expiry by default', () => {
      const expired = makeJWT({ sub: 'u1', tier: 'guest', exp: 1 }); // epoch+1s — long expired
      const parserNoExpiry = new TokenParser();
      expect(() => parserNoExpiry.parse(`Bearer ${expired}`)).not.toThrow();
    });

    it('should reject expired tokens when checkExpiry=true', () => {
      const expired = makeJWT({ sub: 'u1', tier: 'guest', exp: 1 });
      const strictParser = new TokenParser({ checkExpiry: true });
      expect(() => strictParser.parse(`Bearer ${expired}`)).toThrow(TokenParseError);
    });

    it('should accept non-expired tokens when checkExpiry=true', () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600; // 1 hour from now
      const valid = makeJWT({ sub: 'u1', tier: 'premium', exp: futureExp });
      const strictParser = new TokenParser({ checkExpiry: true });
      expect(() => strictParser.parse(`Bearer ${valid}`)).not.toThrow();
    });
  });
});
