'use strict';

/**
 * MetricsAggregator — Collects and aggregates telemetry from all ATS subsystems.
 *
 * Provides a single unified snapshot combining:
 *   - Health monitor state (p99, slope, event loop lag)
 *   - Scoring engine weights and threshold
 *   - Admission controller counters (allowed/shed/audited)
 *   - Audit lane state (token bucket, rejection rate)
 *   - Policy orchestrator state (active policy, Redis status)
 *
 * Maintains a rolling history of snapshots for trend analysis and dashboard
 * time-series visualization.
 */

const { HEALTH_STATES } = require('../shared/constants');

const DEFAULT_HISTORY_SIZE = 120; // 2 minutes of per-second snapshots

class MetricsAggregator {
  /**
   * @param {Object} opts
   * @param {Object} opts.healthMonitor   - HealthMonitor instance
   * @param {Object} opts.scoringEngine   - ScoringEngine instance
   * @param {Object} opts.admissionController - AdmissionController instance
   * @param {Object} [opts.auditLane]     - AuditLane instance (optional)
   * @param {Object} [opts.orchestrator]  - PolicyOrchestrator instance (optional)
   * @param {Object} [opts.autopilot]     - Autopilot instance (optional)
   * @param {number} [opts.historySize]   - Number of snapshots to retain
   */
  constructor(opts = {}) {
    this._healthMonitor = opts.healthMonitor || null;
    this._scoringEngine = opts.scoringEngine || null;
    this._admissionController = opts.admissionController || null;
    this._auditLane = opts.auditLane || null;
    this._orchestrator = opts.orchestrator || null;
    this._autopilot = opts.autopilot || null;
    this._historySize = opts.historySize || DEFAULT_HISTORY_SIZE;

    /** @type {Array<Object>} Rolling history ring */
    this._history = [];
    this._historyIndex = 0;

    /** @type {number|null} Interval timer ID for automatic collection */
    this._timer = null;

    /** Uptime tracking */
    this._startedAt = Date.now();
  }

  /**
   * Take a single snapshot from all registered subsystems.
   * @returns {Object} Unified metrics snapshot with timestamp.
   */
  snapshot() {
    const now = Date.now();

    const snap = {
      timestamp: now,
      uptimeMs: now - this._startedAt,
      health: this._healthMonitor ? this._healthMonitor.getSnapshot() : null,
      scoring: this._scoringEngine ? this._scoringEngine.getSnapshot() : null,
      admission: this._admissionController ? this._admissionController.getSnapshot() : null,
      auditLane: this._auditLane ? this._auditLane.getSnapshot() : null,
      policy: this._orchestrator ? this._orchestrator.getSnapshot() : null,
      autopilot: this._autopilot ? this._autopilot.getSnapshot() : null,
    };

    return snap;
  }

  /**
   * Take a snapshot and push it into the rolling history buffer.
   * @returns {Object} The captured snapshot.
   */
  collect() {
    const snap = this.snapshot();

    if (this._history.length < this._historySize) {
      this._history.push(snap);
    } else {
      this._history[this._historyIndex % this._historySize] = snap;
    }
    this._historyIndex++;

    return snap;
  }

  /**
   * Start automatic collection at a fixed interval.
   * @param {number} [intervalMs=1000] - Collection interval in milliseconds.
   */
  startAutoCollect(intervalMs = 1000) {
    if (this._timer) return; // already running
    this._timer = setInterval(() => this.collect(), intervalMs);
    // Unref so it doesn't keep the process alive
    if (this._timer.unref) this._timer.unref();
  }

  /**
   * Stop automatic collection.
   */
  stopAutoCollect() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  /**
   * Get the rolling history of snapshots, ordered oldest → newest.
   * @param {number} [limit] - Maximum number of snapshots to return.
   * @returns {Array<Object>}
   */
  getHistory(limit) {
    // If buffer hasn't wrapped, return as-is
    if (this._history.length < this._historySize) {
      const arr = [...this._history];
      return limit ? arr.slice(-limit) : arr;
    }

    // Buffer has wrapped — reconstruct in chronological order
    const ordered = [];
    const start = this._historyIndex % this._historySize;
    for (let i = 0; i < this._historySize; i++) {
      ordered.push(this._history[(start + i) % this._historySize]);
    }
    return limit ? ordered.slice(-limit) : ordered;
  }

  /**
   * Compute summary statistics from the history buffer.
   * @returns {Object} Summary with averages and peak values.
   */
  getSummary() {
    const history = this.getHistory();
    if (history.length === 0) {
      return { samples: 0, avgShedRate: 0, peakP99: 0, healthTransitions: 0 };
    }

    let totalShedRate = 0;
    let peakP99 = 0;
    let transitions = 0;
    let lastState = null;

    for (const snap of history) {
      if (snap.admission) {
        totalShedRate += snap.admission.shedRate || 0;
      }
      if (snap.health) {
        const p99 = snap.health.p99 || 0;
        if (p99 > peakP99) peakP99 = p99;
        if (lastState && snap.health.state !== lastState) transitions++;
        lastState = snap.health.state;
      }
    }

    return {
      samples: history.length,
      avgShedRate: +(totalShedRate / history.length).toFixed(4),
      peakP99: +peakP99.toFixed(2),
      healthTransitions: transitions,
    };
  }

  /**
   * Reset history and restart uptime counter.
   */
  reset() {
    this._history = [];
    this._historyIndex = 0;
    this._startedAt = Date.now();
  }

  /**
   * Clean up resources.
   */
  shutdown() {
    this.stopAutoCollect();
  }
}

module.exports = { MetricsAggregator };
