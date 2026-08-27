'use strict';

const { TokenParseError } = require('../shared/errors');
const logger = require('../shared/logger');

/**
 * TokenParser — Extracts and decodes user identity from JWT Bearer tokens.
 *
 * Design decisions:
 *   1. NO cryptographic verification — ATS is a middleware sentinel, not an
 *      auth server. Signature verification would require access to the same
 *      secret/public-key as the identity provider, coupling ATS tightly to
 *      each application's auth setup. Instead, we trust the payload structure
 *      and defer full verification to the downstream auth middleware.
 *
 *   2. Fast-abort under CRITICAL load — when the system is CRITICAL, we skip
 *      expensive parsing and treat all tokens as unauthenticated (AUDIT lane).
 *      This saves CPU during the worst moments and prevents a malformed token
 *      attack from amplifying a thundering herd.
 *
 *   3. Base64url decoding only — JWTs are `header.payload.signature`. We only
 *      decode the payload (index 1). No JSON schema validation — just extract
 *      `tier` and `sub` fields.
 *
 * Token structure expected in payload:
 *   {
 *     "sub": "user_12345",        // user identifier
 *     "tier": "premium",          // user tier (must match configured tiers)
 *     "iat": 1720000000,          // issued at (optional)
 *     "exp": 1720086400           // expiry (optional)
 *   }
 */
class TokenParser {
  /**
   * @param {Object} [options]
   * @param {boolean} [options.checkExpiry=false] — If true, reject expired tokens.
   */
  constructor(options = {}) {
    this._checkExpiry = options.checkExpiry || false;
  }

  /**
   * Parse a raw Authorization header value and extract user identity.
   * Returns null (not an error) if the header is missing — missing token
   * is a normal case for unauthenticated guest traffic.
   *
   * @param {string|undefined} authHeader — Value of the Authorization header.
   * @param {boolean} [isCritical=false] — If true, fast-abort (skip parsing).
   * @returns {{ sub: string, tier: string }|null}
   * @throws {TokenParseError} If the token is structurally malformed.
   */
  parse(authHeader, isCritical = false) {
    // Fast-abort under CRITICAL load — treat as unauthenticated
    if (isCritical) {
      return null;
    }

    // No header — unauthenticated guest, not an error
    if (!authHeader) {
      return null;
    }

    // Must be a Bearer token
    if (!authHeader.startsWith('Bearer ')) {
      throw new TokenParseError('Authorization header must use Bearer scheme');
    }

    const token = authHeader.slice(7).trim();

    if (!token) {
      throw new TokenParseError('Bearer token is empty');
    }

    return this._decodeJWT(token);
  }

  /**
   * Decode the JWT payload section without signature verification.
   *
   * @param {string} token
   * @returns {{ sub: string, tier: string }}
   * @throws {TokenParseError}
   */
  _decodeJWT(token) {
    const parts = token.split('.');

    if (parts.length !== 3) {
      throw new TokenParseError(
        `JWT must have 3 parts (header.payload.signature), got ${parts.length}`
      );
    }

    let payload;
    try {
      // Base64url → Base64 → Buffer → JSON
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = Buffer.from(base64, 'base64').toString('utf8');
      payload = JSON.parse(json);
    } catch (err) {
      throw new TokenParseError(`Failed to decode JWT payload: ${err.message}`);
    }

    // Check expiry if configured
    if (this._checkExpiry && payload.exp) {
      const nowSeconds = Math.floor(Date.now() / 1000);
      if (payload.exp < nowSeconds) {
        throw new TokenParseError(
          `JWT token expired at ${new Date(payload.exp * 1000).toISOString()}`
        );
      }
    }

    return {
      sub: payload.sub || 'anonymous',
      tier: (payload.tier || 'guest').toLowerCase(),
    };
  }

  /**
   * Express middleware factory — attaches parsed identity to req.user.
   * Does NOT reject requests; sets req.user = null for missing/malformed tokens
   * so the AdmissionController can route to the Audit Lane.
   *
   * @returns {Function} Express middleware (req, res, next)
   */
  middleware() {
    return (req, res, next) => {
      try {
        req.user = this.parse(req.headers['authorization']);
      } catch (err) {
        // Token is present but malformed — mark as null for Audit Lane
        logger.warn({ event: 'token_parse_error', error: err.message, url: req.url });
        req.user = null;
      }
      next();
    };
  }
}

module.exports = { TokenParser };
