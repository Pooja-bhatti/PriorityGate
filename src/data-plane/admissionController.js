'use strict';

const logger = require('../shared/logger');
const { HTTP_STATUS, HEALTH_STATES } = require('../shared/constants');

/**
 * AdmissionController — Converts a ScoringEngine decision into an HTTP response.
 *
 * Responsibilities:
 *   1. Format HTTP 429 (shed) and HTTP 503 (critical unavailable) responses
 *      with structured JSON bodies and Retry-After headers.
 *   2. Track admission metrics (allow/shed/audit counts) for telemetry.
 *   3. Provide a clean interface between trafficGuard.js and the rest of the
 *      system — the guard just calls admit() and acts on the result.
 *   4. Smart Backpressure: dynamic Retry-After based on priority score + jitter.
 *      Premium users (~2s), Guest users (~15s), with 0–2s random jitter.
 *   5. Fast Fail: O(1) instant rejection for unauthenticated traffic in CRITICAL state.
 *
 * Response format for shed requests:
 *   HTTP 429 Too Many Requests
 *   {
 *     "error": "load_shed",
 *     "message": "Request shed due to high system load. Please retry.",
 *     "state": "DEGRADED",
 *     "score": 0.08,
 *     "retryAfter": 3
 *   }
 */
class AdmissionController {
  /**
   * @param {Object} config
   * @param {number} [config.retryAfterSeconds=5] — Value for Retry-After header on 429s.
   */
  constructor(config = {}) {
    this._retryAfterSeconds = config.retryAfterSeconds || 5;

    // Telemetry counters
    this._counters = {
      allowed: 0,
      shed: 0,
      audited: 0,
      fastFailed: 0,
      total: 0,
    };
  }

  /**
   * Calculate a dynamic Retry-After value based on the request's priority score.
   * Higher-priority users get shorter wait times; lower-priority get longer.
   * Random jitter (0–2s) prevents the Thundering Herd problem.
   *
   * @param {number} score — Priority score (0–1) from the scoring engine.
   * @returns {number} Retry-After in whole seconds.
   */
  _computeRetryAfter(score) {
    // Base wait: higher score = lower wait time
    // score=1.0 → baseWait=2, score=0.5 → baseWait=8, score=0 → baseWait=15
    const baseWait = Math.max(2, 15 - (score * 15));
    // Add 0–2 seconds of random jitter to spread retry attempts
    const jitter = Math.random() * 2;
    return Math.floor(baseWait + jitter);
  }

  /**
   * Process an admission decision and either call next() or terminate the request.
   *
   * @param {Object} decision — Result from ScoringEngine.evaluate()
   * @param {string} decision.action — 'ALLOW' | 'SHED' | 'AUDIT'
   * @param {number} decision.score — Priority score (0–1)
   * @param {string} decision.reason — Human-readable explanation
   * @param {string} healthState — Current health state for response body
   * @param {Object} res — Express response object
   * @param {Function} next — Express next() function
   * @returns {boolean} true if request was allowed through, false if terminated.
   */
  admit(decision, healthState, res, next) {
    this._counters.total++;

    switch (decision.action) {
      case 'ALLOW':
        this._counters.allowed++;
        next();
        return true;

      case 'SHED': {
        this._counters.shed++;
        const retryAfter = this._computeRetryAfter(decision.score);
        logger.info({
          event: 'request_shed',
          state: healthState,
          score: decision.score,
          retryAfter,
          reason: decision.reason,
        });
        res
          .status(HTTP_STATUS.TOO_MANY_REQUESTS)
          .set('Retry-After', String(retryAfter))
          .json({
            error: 'load_shed',
            message: 'Request shed due to high system load. Please retry.',
            state: healthState,
            score: decision.score,
            retryAfter,
          });
        return false;
      }

      case 'AUDIT':
        // Caller (trafficGuard) will route to AuditLane — we just count it here
        this._counters.audited++;
        return false; // signal to caller: do not call next() yet

      default:
        // Unknown action — fail safe: allow
        logger.warn({ event: 'unknown_admission_action', action: decision.action });
        this._counters.allowed++;
        next();
        return true;
    }
  }

  /**
   * Send a 503 Service Unavailable response for CRITICAL state full rejection.
   *
   * @param {Object} res — Express response object
   * @param {string} reason — Reason message for the response body
   */
  sendUnavailable(res, reason) {
    res.status(HTTP_STATUS.SERVICE_UNAVAILABLE).json({
      error: 'service_unavailable',
      message: reason || 'Service temporarily unavailable. Please retry later.',
    });
  }

  /**
   * Send a 401 Unauthorized response for rejected Audit Lane requests.
   *
   * @param {Object} res — Express response object
   * @param {string} reason — Reason message
   * @param {number} statusCode — HTTP status code to use (429 or 503)
   */
  sendAuditRejection(res, reason, statusCode) {
    const code = statusCode || HTTP_STATUS.TOO_MANY_REQUESTS;
    if (code === HTTP_STATUS.TOO_MANY_REQUESTS) {
      // Unauthenticated traffic gets longest retry window (score=0)
      const retryAfter = this._computeRetryAfter(0);
      res.set('Retry-After', String(retryAfter));
    }
    res.status(code).json({
      error: code === HTTP_STATUS.SERVICE_UNAVAILABLE ? 'service_unavailable' : 'rate_limited',
      message: reason,
    });
  }

  /**
   * Fast Fail — O(1) instant rejection for unauthenticated traffic in CRITICAL state.
   *
   * This is called at the very top of the middleware pipeline BEFORE any scoring,
   * token parsing, or audit checks. The goal is to shed CPU-expensive math
   * operations during extreme volumetric load.
   *
   * @param {Object} res — Express response object
   */
  sendFastFail(res) {
    this._counters.fastFailed++;
    this._counters.total++;
    const retryAfter = this._computeRetryAfter(0);
    logger.info({ event: 'fast_fail', retryAfter });
    res
      .status(HTTP_STATUS.TOO_MANY_REQUESTS)
      .set('Retry-After', String(retryAfter))
      .json({
        error: 'fast_fail',
        message: 'System under extreme load — unauthenticated requests temporarily blocked.',
        retryAfter,
      });
  }

  /**
   * Return telemetry snapshot for dashboard display.
   */
  getSnapshot() {
    const { allowed, shed, audited, fastFailed, total } = this._counters;
    return {
      total,
      allowed,
      shed,
      audited,
      fastFailed,
      shedRate: total > 0 ? Math.round((shed / total) * 10000) / 100 : 0,
      allowRate: total > 0 ? Math.round((allowed / total) * 10000) / 100 : 0,
    };
  }

  /**
   * Reset counters. Useful for testing.
   */
  reset() {
    this._counters = { allowed: 0, shed: 0, audited: 0, fastFailed: 0, total: 0 };
  }
}

module.exports = { AdmissionController };
