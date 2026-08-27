'use strict';

const logger = require('../shared/logger');

/**
 * CostRegistry — Tracks per-endpoint execution cost using Exponential
 * Moving Averages (EMA).
 *
 * EMA formula:
 *   EMA_new = α * latency_current + (1 - α) * EMA_prev
 *
 * Why EMA over sliding window:
 *   - Sliding window: O(N) memory per endpoint (N = window size).
 *   - EMA: O(1) memory per endpoint — just one float.
 *   - For a middleware on every request path, this matters.
 *
 * Sampling:
 *   To prevent CPU exhaustion on Node.js's single thread, cost updates
 *   are sampled randomly (controlled by `sampleRate`). Not every request
 *   triggers a recalculation — only a configurable fraction.
 */
class CostRegistry {
  /**
   * @param {number} alpha — EMA decay factor (0–1). Lower = more stable.
   * @param {number} sampleRate — Fraction of requests to actually track (0–1).
   */
  constructor(alpha = 0.1, sampleRate = 0.1) {
    if (alpha <= 0 || alpha > 1) {
      throw new RangeError('Alpha must be in (0, 1]');
    }
    if (sampleRate <= 0 || sampleRate > 1) {
      throw new RangeError('Sample rate must be in (0, 1]');
    }

    this._alpha = alpha;
    this._sampleRate = sampleRate;

    /** @type {Map<string, number>} endpoint → EMA cost */
    this._costs = new Map();
  }

  /**
   * Record a latency observation for a given endpoint.
   * The update is probabilistically sampled — only ~sampleRate fraction
   * of calls will actually update the EMA.
   *
   * @param {string} endpoint — e.g., '/checkout'
   * @param {number} latencyMs — observed request duration in ms.
   * @returns {boolean} Whether the EMA was actually updated.
   */
  record(endpoint, latencyMs) {
    // Probabilistic sampling — skip most updates to save CPU
    if (Math.random() > this._sampleRate) {
      return false;
    }

    const prev = this._costs.get(endpoint);

    if (prev === undefined) {
      // First observation: seed with actual latency
      this._costs.set(endpoint, latencyMs);
    } else {
      // EMA update: α * current + (1 - α) * previous
      const updated = this._alpha * latencyMs + (1 - this._alpha) * prev;
      this._costs.set(endpoint, updated);
    }

    return true;
  }

  /**
   * Get the current EMA cost for an endpoint.
   * Returns 0 if the endpoint has never been observed.
   *
   * @param {string} endpoint
   * @returns {number} EMA cost in ms.
   */
  getCost(endpoint) {
    return this._costs.get(endpoint) || 0;
  }

  /**
   * Get all tracked endpoint costs as a plain object.
   * Used by the telemetry streamer for dashboard display.
   *
   * @returns {Object<string, number>}
   */
  getAllCosts() {
    const result = {};
    for (const [endpoint, cost] of this._costs) {
      result[endpoint] = Math.round(cost * 100) / 100;
    }
    return result;
  }

  /**
   * Get the normalized cost for an endpoint (0–1 range).
   * Normalized against the maximum observed cost across all endpoints.
   * Returns 0 if no endpoints have been tracked or max cost is 0.
   *
   * @param {string} endpoint
   * @returns {number} Normalized cost (0–1).
   */
  getNormalizedCost(endpoint) {
    const cost = this.getCost(endpoint);
    if (cost === 0) {
      return 0;
    }

    let maxCost = 0;
    for (const c of this._costs.values()) {
      if (c > maxCost) {
        maxCost = c;
      }
    }

    return maxCost > 0 ? cost / maxCost : 0;
  }

  /**
   * Reset all tracked costs. Useful for testing or policy resets.
   */
  reset() {
    this._costs.clear();
  }
}

module.exports = { CostRegistry };
