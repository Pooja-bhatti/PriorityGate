'use strict';

/**
 * adminAuth — API key authentication middleware for the Admin API.
 *
 * The Admin API controls live system behaviour (shed thresholds, user tiers,
 * weights). Access must be restricted to operators only — never exposed
 * publicly without authentication.
 *
 * Approach: Static API key via 'X-Admin-Key' header.
 * The key is set via the ATS_ADMIN_API_KEY environment variable.
 *
 * Design decisions:
 *   - If ATS_ADMIN_API_KEY is not set, the middleware BLOCKS all requests.
 *     An unconfigured admin API should fail-closed, not fail-open.
 *   - Constant-time comparison is used to prevent timing-based key guessing.
 *     (crypto.timingSafeEqual prevents attackers from learning the key length
 *      via response time differences)
 *   - 401 (not 403) because the request lacks valid credentials, not because
 *     the credentials are valid but insufficient.
 */

const crypto = require('crypto');

/**
 * Create the admin authentication middleware.
 *
 * @param {Object} [config] — Config object. Falls back to process.env.
 * @param {string} [config.adminApiKey] — Expected API key.
 * @returns {Function} Express middleware (req, res, next)
 */
function adminAuth(config = {}) {
  const expectedKey = config.adminApiKey || process.env.ATS_ADMIN_API_KEY || '';

  return (req, res, next) => {
    // Fail-closed: no key configured → reject all requests
    if (!expectedKey) {
      return res.status(503).json({
        error: 'admin_unconfigured',
        message: 'Admin API is not configured. Set ATS_ADMIN_API_KEY to enable.',
      });
    }

    const providedKey = req.headers['x-admin-key'] || '';

    // Constant-time comparison to prevent timing attacks
    let match = false;
    try {
      const expected = Buffer.from(expectedKey, 'utf8');
      const provided = Buffer.from(providedKey, 'utf8');
      // Only compare if lengths match (timingSafeEqual requires equal lengths)
      if (expected.length === provided.length) {
        match = crypto.timingSafeEqual(expected, provided);
      }
    } catch (_) {
      match = false;
    }

    if (!match) {
      return res.status(401).json({
        error: 'unauthorized',
        message: 'Valid X-Admin-Key header required',
      });
    }

    next();
  };
}

module.exports = { adminAuth };
