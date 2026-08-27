'use strict';

const logger = require('../shared/logger');
const { HTTP_STATUS, HEALTH_STATES } = require('../shared/constants');

/**
 * AuditLane — A rate-limited isolation channel for suspicious or
 * unauthenticated traffic.
 *
 * Design decisions:
 *   1. Token-bucket rate limiter (not a leaky bucket): allows short bursts
 *      while maintaining a long-term average. This prevents the audit lane
 *      from completely blocking probing traffic but caps the bandwidth it
 *      consumes.
 *
 *   2. Separate from main shedding logic: unauthenticated traffic is NEVER
 *      scored against authenticated traffic — it would distort EMA cost
 *      data and allow an attacker to game the scoring system.
 *
 *   3. Low default limit (10 req/s): enough for legitimate guests to browse
 *      but not enough for scrapers, scanners, or credential stuffers to
 *      cause damage during a thundering herd.
 *
 *   4. In CRITICAL state, the rate limit drops to zero — all unauthenticated
 *      traffic is rejected with 503 (not 429) to signal full unavailability.
 */
class AuditLane {
  /**
   * @param {Object} config
   * @param {number} config.auditBandwidthLimit — Max requests/second for unauthenticated traffic.
   */
  constructor(config) {
    this._limit = config.auditBandwidthLimit || 10;

    // Token bucket state
    this._tokens = this._limit;         // current token count
    this._lastRefill = Date.now();       // when tokens were last refilled
    this._requestCount = 0;             // total requests processed through audit lane
    this._rejectedCount = 0;            // total rejected (used for telemetry)
  }

  /**
   * Refill the token bucket based on elapsed time since last refill.
   * Called before every admission check.
   */
  _refill() {
    const now = Date.now();
    const elapsed = (now - this._lastRefill) / 1000; // seconds
    const newTokens = elapsed * this._limit;

    this._tokens = Math.min(this._limit, this._tokens + newTokens);
    this._lastRefill = now;
  }

  /**
   * Check whether a request should be admitted through the Audit Lane.
   * Consumes one token if admitted.
   *
   * @param {string} ip — Client IP address (for logging).
   * @param {string} url — Request URL (for logging).
   * @param {string} healthState — Current system health state.
   * @returns {{ admitted: boolean, reason: string }}
   */
  check(ip, url, healthState) {
    this._requestCount++;

    // In CRITICAL state — reject ALL unauthenticated traffic immediately
    if (healthState === HEALTH_STATES.CRITICAL) {
      this._rejectedCount++;
      logger.warn({
        event: 'audit_lane_critical_reject',
        ip,
        url,
        reason: 'System CRITICAL — unauthenticated traffic fully rejected',
      });
      return {
        admitted: false,
        reason: 'Service temporarily unavailable — please authenticate and retry',
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      };
    }

    // Token bucket check
    this._refill();

    if (this._tokens < 1) {
      this._rejectedCount++;
      logger.warn({
        event: 'audit_lane_rate_limited',
        ip,
        url,
        tokens: this._tokens.toFixed(2),
      });
      return {
        admitted: false,
        reason: 'Audit Lane rate limit exceeded — unauthenticated request throttled',
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      };
    }

    // Consume one token and admit
    this._tokens -= 1;

    logger.info({
      event: 'audit_lane_admitted',
      ip,
      url,
      tokensRemaining: this._tokens.toFixed(2),
    });

    return {
      admitted: true,
      reason: 'Unauthenticated request admitted via Audit Lane',
      statusCode: HTTP_STATUS.OK,
    };
  }

  /**
   * Return telemetry snapshot for dashboard display.
   */
  getSnapshot() {
    return {
      limit: this._limit,
      tokens: Math.round(this._tokens * 100) / 100,
      requestCount: this._requestCount,
      rejectedCount: this._rejectedCount,
      rejectionRate: this._requestCount > 0
        ? Math.round((this._rejectedCount / this._requestCount) * 10000) / 100
        : 0,
    };
  }

  /**
   * Reset state. Useful for testing.
   */
  reset() {
    this._tokens = this._limit;
    this._lastRefill = Date.now();
    this._requestCount = 0;
    this._rejectedCount = 0;
  }
}

module.exports = { AuditLane };
