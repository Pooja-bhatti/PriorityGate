'use strict';

const { CostRegistry } = require('./costRegistry');
const { HEALTH_STATES, TASK_CRITICALITY, DEFAULT_TASK_CRITICALITY } = require('../shared/constants');

/**
 * ScoringEngine — Computes a priority score for incoming requests and
 * makes admission decisions based on system health.
 *
 * Priority Score formula:
 *   score = (w1 * userTierValue) + (w2 * taskCriticality) - (w3 * normalizedEndpointCost)
 *
 * Design decisions:
 *   1. Early Exit: When system health is HEALTHY, scoring is bypassed
 *      entirely — the middleware becomes a no-op passthrough.
 *   2. Sampled cost tracking: The CostRegistry only updates on a fraction
 *      of requests to prevent CPU exhaustion on the single Node.js thread.
 *   3. Linear model: Chosen for O(1) computation time and interpretability.
 *      Can be replaced with ML-based scoring in future iterations.
 */
class ScoringEngine {
  /**
   * @param {Object} config — Configuration from configLoader.
   * @param {Object} config.weights — { userTier, taskCriticality, endpointCost }
   * @param {Object} [config.userTiers] — custom user tiers mapping (tier -> numeric weight)
   * @param {string} [config.defaultUserTier] — key for fallback tier
   * @param {number} config.alpha — EMA decay factor
   * @param {number} config.costSampleRate — Fraction of requests to sample for cost tracking
   * @param {number} config.shedThreshold — Score below which requests are shed
   */
  constructor(config) {
    this._weights = { ...config.weights };
    this._shedThreshold = config.shedThreshold;
    this._userTiers = config.userTiers ? { ...config.userTiers } : { premium: 1.0, standard: 0.5, guest: 0.1 };
    this._defaultUserTier = config.defaultUserTier || 'guest';
    this._costRegistry = new CostRegistry(config.alpha, config.costSampleRate);
  }

  /**
   * Access the underlying CostRegistry (for telemetry and testing).
   */
  get costRegistry() {
    return this._costRegistry;
  }

  /**
   * Access the current shedding threshold.
   */
  get shedThreshold() {
    return this._shedThreshold;
  }

  /**
   * Access current user tiers mapping.
   */
  get userTiers() {
    return this._userTiers;
  }

  /**
   * Access the default user tier key.
   */
  get defaultUserTier() {
    return this._defaultUserTier;
  }

  /**
   * Update scoring weights at runtime (from policy hot-reload).
   * @param {Object} newWeights — { userTier, taskCriticality, endpointCost }
   */
  updateWeights(newWeights) {
    if (newWeights.userTier !== undefined) {
      this._weights.userTier = newWeights.userTier;
    }
    if (newWeights.taskCriticality !== undefined) {
      this._weights.taskCriticality = newWeights.taskCriticality;
    }
    if (newWeights.endpointCost !== undefined) {
      this._weights.endpointCost = newWeights.endpointCost;
    }
  }

  /**
   * Update the shedding threshold at runtime (from policy hot-reload).
   * @param {number} threshold
   */
  updateShedThreshold(threshold) {
    this._shedThreshold = threshold;
  }

  /**
   * Get the current active shed threshold.
   * Useful for the Autopilot feedback loop.
   *
   * @returns {number}
   */
  getShedThreshold() {
    return this._shedThreshold;
  }

  /**
   * Update user tiers mapping at runtime (from policy hot-reload).
   * @param {Object} newUserTiers — { tier: weight }
   */
  updateUserTiers(newUserTiers) {
    this._userTiers = { ...newUserTiers };
  }

  /**
   * Update default user tier key at runtime (from policy hot-reload).
   * @param {string} defaultUserTier
   */
  updateDefaultUserTier(defaultUserTier) {
    this._defaultUserTier = defaultUserTier;
  }

  /**
   * Resolve the numeric tier value for a user tier string.
   * Falls back to default tier value for unknown tiers.
   *
   * @param {string} tier — e.g., 'PREMIUM', 'STANDARD', 'GUEST'
   * @returns {number}
   */
  resolveUserTier(tier) {
    if (!tier) {
      return this._userTiers[this._defaultUserTier] || 0.1;
    }
    const normalized = tier.toLowerCase();
    return this._userTiers[normalized] !== undefined
      ? this._userTiers[normalized]
      : (this._userTiers[this._defaultUserTier] || 0.1);
  }

  /**
   * Resolve the criticality value for an endpoint path.
   * Falls back to DEFAULT_TASK_CRITICALITY for unknown endpoints.
   *
   * @param {string} endpoint — e.g., '/checkout'
   * @returns {number}
   */
  resolveTaskCriticality(endpoint) {
    return TASK_CRITICALITY[endpoint] !== undefined
      ? TASK_CRITICALITY[endpoint]
      : DEFAULT_TASK_CRITICALITY;
  }

  /**
   * Compute the priority score for a request.
   *
   * score = (w1 * userTier) + (w2 * taskCriticality) - (w3 * normalizedCost)
   *
   * @param {string} userTier — e.g., 'PREMIUM'
   * @param {string} endpoint — e.g., '/checkout'
   * @returns {number} Priority score (higher = more important).
   */
  computeScore(userTier, endpoint) {
    const tierValue = this.resolveUserTier(userTier);
    const criticality = this.resolveTaskCriticality(endpoint);
    const normalizedCost = this._costRegistry.getNormalizedCost(endpoint);

    const score =
      this._weights.userTier * tierValue +
      this._weights.taskCriticality * criticality -
      this._weights.endpointCost * normalizedCost;

    return Math.round(score * 1000) / 1000; // 3 decimal places
  }

  /**
   * Make an admission decision for a request based on the current health state.
   *
   * Returns an object with:
   *   - action: 'ALLOW' | 'SHED' | 'AUDIT'
   *   - score: the computed priority score
   *   - reason: human-readable explanation
   *
   * Decision logic:
   *   - HEALTHY state → Early Exit, allow all requests (no scoring).
   *   - DEGRADED state → Compute score; shed if below threshold.
   *   - CRITICAL state → Compute score; shed aggressively (higher threshold).
   *
   * @param {string} healthState — Current system health state.
   * @param {string} userTier — e.g., 'PREMIUM'
   * @param {string} endpoint — e.g., '/checkout'
   * @param {boolean} hasValidToken — Whether the request has a valid auth token.
   * @returns {{ action: string, score: number, reason: string }}
   */
  evaluate(healthState, userTier, endpoint, hasValidToken = true) {
    // Audit Lane: unauthenticated traffic gets isolated regardless of state
    if (!hasValidToken) {
      return {
        action: 'AUDIT',
        score: 0,
        reason: 'Missing or invalid authentication token — routed to Audit Lane',
      };
    }

    // Early Exit: HEALTHY state → allow everything, skip scoring
    if (healthState === HEALTH_STATES.HEALTHY) {
      return {
        action: 'ALLOW',
        score: 1,
        reason: 'System healthy — early exit, no scoring required',
      };
    }

    // Compute priority score
    const score = this.computeScore(userTier, endpoint);

    // Determine effective threshold based on health state
    // In CRITICAL state, threshold is raised by 50% for more aggressive shedding
    const effectiveThreshold = healthState === HEALTH_STATES.CRITICAL
      ? Math.min(this._shedThreshold * 1.5, 0.95)
      : this._shedThreshold;

    if (score < effectiveThreshold) {
      return {
        action: 'SHED',
        score,
        reason: `Priority score ${score} below threshold ${effectiveThreshold} — request shed`,
      };
    }

    return {
      action: 'ALLOW',
      score,
      reason: `Priority score ${score} above threshold ${effectiveThreshold} — request allowed`,
    };
  }

  /**
   * Record request completion cost for EMA tracking.
   * This is called after a request completes, not during admission.
   *
   * @param {string} endpoint — e.g., '/checkout'
   * @param {number} latencyMs — How long the request took.
   */
  recordRequestCost(endpoint, latencyMs) {
    this._costRegistry.record(endpoint, latencyMs);
  }

  /**
   * Return a snapshot of current scoring state for telemetry.
   */
  getSnapshot() {
    return {
      weights: { ...this._weights },
      shedThreshold: this._shedThreshold,
      endpointCosts: this._costRegistry.getAllCosts(),
    };
  }

  /**
   * Reset scoring state. Useful for testing.
   */
  reset() {
    this._costRegistry.reset();
  }
}

module.exports = { ScoringEngine };
