'use strict';

/**
 * SafePolicy — The immutable fallback policy for ATS.
 *
 * Used when:
 *   1. Redis is not reachable at startup (fail-open: system starts without policy data)
 *   2. An incoming policy update fails validation (reject the update, keep current policy)
 *   3. A deserialized Redis message is malformed (ignore and keep current policy)
 *
 * Design decisions:
 *   - Fail-OPEN (not fail-CLOSED): when Redis is unavailable, we do NOT stop
 *     the service. We continue running with conservative default limits.
 *     Stopping the service because the control plane is unreachable would turn
 *     a Redis outage into a full application outage — unacceptable.
 *
 *   - Conservative defaults: the safe policy uses a slightly tighter shedThreshold
 *     (0.4 vs. 0.3 normal) to be more protective during degraded conditions when
 *     we may be running with stale configuration.
 *
 *   - Immutable: Object.freeze ensures no code path accidentally mutates the fallback.
 *     If you need to apply a policy, you merge it over a clone — never mutate safe policy.
 */
const SAFE_POLICY = Object.freeze({
  /**
   * Slightly higher than default (0.3) to be more protective when running
   * without live Redis configuration updates.
   */
  shedThreshold: 0.4,

  /**
   * Conservative standard tier weight (all tiers reduced toward caution).
   */
  userTiers: Object.freeze({
    premium: 1.0,
    standard: 0.5,
    guest: 0.1,
  }),

  /**
   * Default fallback tier for unknown JWT tiers.
   */
  defaultUserTier: 'guest',

  /**
   * Default scoring weights — balanced across user tier, task criticality, cost.
   */
  weights: Object.freeze({
    userTier: 0.5,
    taskCriticality: 0.3,
    endpointCost: 0.2,
  }),

  /**
   * Retry-After header value in seconds for shed responses.
   */
  retryAfterSeconds: 5,

  /**
   * Unauthenticated bandwidth budget: 10 req/s in safe mode.
   */
  auditBandwidthLimit: 10,
});

/**
 * Returns a deep clone of the safe policy, safe to mutate.
 * Use this to produce a base that can be merged with an incoming update.
 *
 * @returns {Object}
 */
function getSafePolicy() {
  return JSON.parse(JSON.stringify(SAFE_POLICY));
}

/**
 * Merge a validated policy update onto the current policy.
 * Only keys present in the update are changed — missing keys keep their
 * current value. This makes partial updates safe.
 *
 * @param {Object} current — Current active policy object.
 * @param {Object} update — Validated partial policy update.
 * @returns {Object} New merged policy (plain object, not frozen).
 */
function mergePolicy(current, update) {
  const next = JSON.parse(JSON.stringify(current)); // deep clone

  if (update.shedThreshold !== undefined) {
    next.shedThreshold = update.shedThreshold;
  }
  if (update.userTiers !== undefined) {
    next.userTiers = { ...next.userTiers, ...update.userTiers };
  }
  if (update.defaultUserTier !== undefined) {
    next.defaultUserTier = update.defaultUserTier;
  }
  if (update.weights !== undefined) {
    next.weights = { ...next.weights, ...update.weights };
  }
  if (update.retryAfterSeconds !== undefined) {
    next.retryAfterSeconds = update.retryAfterSeconds;
  }
  if (update.auditBandwidthLimit !== undefined) {
    next.auditBandwidthLimit = update.auditBandwidthLimit;
  }

  return next;
}

module.exports = { SAFE_POLICY, getSafePolicy, mergePolicy };
