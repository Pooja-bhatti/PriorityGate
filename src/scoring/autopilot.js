'use strict';

const { EventEmitter } = require('events');
const { HEALTH_STATES } = require('../shared/constants');
const logger = require('../shared/logger');

/**
 * Autopilot — Self-Healing Threshold Controller
 *
 * Implements a feedback loop inspired by TCP congestion control:
 *   - CRITICAL state:  Aggressively increment threshold (+0.05/tick) → shed more traffic
 *   - DEGRADED state:  Hold steady → wait for latency to stabilize
 *   - HEALTHY state:   Slowly decay threshold (-0.02/tick) → restore baseline capacity
 *
 * The system will never drop below the admin-configured baseline threshold,
 * ensuring the human operator always retains ultimate control over minimum
 * protection levels.
 *
 * Design decisions:
 *   1. Separate class (not embedded in ScoringEngine) for testability and SRP.
 *   2. EventEmitter so dashboard can stream live threshold changes.
 *   3. Configurable step sizes for tuning aggressiveness.
 *   4. Cap at 0.95 (never shed 100% — always allow some premium traffic).
 *   5. Floor at baseline (never weaker than the admin's manual setting).
 */
class Autopilot extends EventEmitter {
  /**
   * @param {Object} opts
   * @param {Object} opts.healthMonitor   — HealthMonitor instance (reads .state)
   * @param {Object} opts.scoringEngine   — ScoringEngine instance (reads/writes threshold)
   * @param {number} [opts.tickMs=1000]   — Feedback loop interval in ms
   * @param {number} [opts.incrementStep=0.05] — Threshold increase per tick in CRITICAL
   * @param {number} [opts.decrementStep=0.02] — Threshold decrease per tick in HEALTHY
   * @param {number} [opts.maxThreshold=0.95]  — Absolute ceiling for active threshold
   */
  constructor(opts = {}) {
    super();

    this._healthMonitor = opts.healthMonitor;
    this._scoringEngine = opts.scoringEngine;
    this._tickMs = opts.tickMs || 1000;
    this._incrementStep = opts.incrementStep || 0.05;
    this._decrementStep = opts.decrementStep || 0.02;
    this._maxThreshold = opts.maxThreshold || 0.95;

    /** Whether the autopilot feedback loop is currently active */
    this._enabled = false;

    /** The admin-configured baseline threshold (floor for decay) */
    this._baselineThreshold = this._scoringEngine
      ? this._scoringEngine.getShedThreshold()
      : 0.3;

    /** The live, dynamically tuned threshold */
    this._activeThreshold = this._baselineThreshold;

    /** Interval timer handle */
    this._timer = null;

    /** Telemetry: count of adjustments made */
    this._adjustmentCount = 0;

    /** Telemetry: last action taken */
    this._lastAction = 'idle';
  }

  /**
   * Enable the autopilot feedback loop.
   * Captures the current manual threshold as the baseline floor.
   */
  enable() {
    if (this._enabled) return;

    // Capture the current manual threshold as the baseline
    this._baselineThreshold = this._scoringEngine
      ? this._scoringEngine.getShedThreshold()
      : 0.3;
    this._activeThreshold = this._baselineThreshold;
    this._enabled = true;
    this._adjustmentCount = 0;
    this._lastAction = 'enabled';

    // Start the feedback loop
    this._timer = setInterval(() => this._tick(), this._tickMs);
    if (this._timer.unref) this._timer.unref();

    // Push initial threshold to scoring engine
    this._applyThreshold();

    logger.info({
      event: 'autopilot_enabled',
      baselineThreshold: this._baselineThreshold,
      activeThreshold: this._activeThreshold,
    });

    this.emit('autopilot:enabled', this.getSnapshot());
  }

  /**
   * Disable the autopilot and restore the baseline threshold.
   */
  disable() {
    if (!this._enabled) return;

    this._enabled = false;
    this._lastAction = 'disabled';

    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }

    // Restore baseline threshold
    this._activeThreshold = this._baselineThreshold;
    this._applyThreshold();

    logger.info({
      event: 'autopilot_disabled',
      restoredThreshold: this._baselineThreshold,
    });

    this.emit('autopilot:disabled', this.getSnapshot());
  }

  /**
   * Whether autopilot is currently enabled.
   * @returns {boolean}
   */
  get enabled() {
    return this._enabled;
  }

  /**
   * The current active (dynamic) threshold.
   * @returns {number}
   */
  get activeThreshold() {
    return this._activeThreshold;
  }

  /**
   * The admin-configured baseline threshold.
   * @returns {number}
   */
  get baselineThreshold() {
    return this._baselineThreshold;
  }

  /**
   * Core feedback loop tick — runs every _tickMs.
   * Reads current health state and adjusts the active threshold accordingly.
   * @private
   */
  _tick() {
    if (!this._enabled || !this._healthMonitor) return;

    const state = this._healthMonitor.state;
    const prevThreshold = this._activeThreshold;

    switch (state) {
      case HEALTH_STATES.CRITICAL:
        // System is dying — aggressively drop more traffic
        this._activeThreshold = Math.min(
          this._maxThreshold,
          this._activeThreshold + this._incrementStep
        );
        this._lastAction = 'increment';
        break;

      case HEALTH_STATES.DEGRADED:
        // System is struggling but stable — hold steady
        this._lastAction = 'hold';
        break;

      case HEALTH_STATES.HEALTHY:
        // System has excess capacity — slowly relax defenses
        this._activeThreshold = Math.max(
          this._baselineThreshold,
          this._activeThreshold - this._decrementStep
        );
        this._lastAction = 'decrement';
        break;

      default:
        this._lastAction = 'unknown_state';
        break;
    }

    // Round to avoid floating-point drift
    this._activeThreshold = Math.round(this._activeThreshold * 100) / 100;

    // Only apply if threshold actually changed
    if (this._activeThreshold !== prevThreshold) {
      this._adjustmentCount++;
      this._applyThreshold();

      logger.info({
        event: 'autopilot_threshold_adjusted',
        action: this._lastAction,
        healthState: state,
        previous: prevThreshold,
        active: this._activeThreshold,
        baseline: this._baselineThreshold,
      });

      this.emit('autopilot:adjusted', this.getSnapshot());
    }
  }

  /**
   * Push the active threshold to the scoring engine.
   * @private
   */
  _applyThreshold() {
    if (this._scoringEngine) {
      this._scoringEngine.updateShedThreshold(this._activeThreshold);
    }
  }

  /**
   * Update the baseline threshold (called when admin changes threshold manually).
   * If autopilot is active and the new baseline is above the active threshold,
   * the active threshold is raised to match.
   *
   * @param {number} newBaseline
   */
  updateBaseline(newBaseline) {
    this._baselineThreshold = newBaseline;

    if (this._enabled && this._activeThreshold < newBaseline) {
      this._activeThreshold = newBaseline;
      this._applyThreshold();
    }
  }

  /**
   * Return a telemetry snapshot for dashboard display.
   * @returns {Object}
   */
  getSnapshot() {
    return {
      enabled: this._enabled,
      baselineThreshold: this._baselineThreshold,
      activeThreshold: this._activeThreshold,
      lastAction: this._lastAction,
      adjustmentCount: this._adjustmentCount,
    };
  }

  /**
   * Graceful shutdown — stop the feedback loop timer.
   */
  shutdown() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._enabled = false;
    logger.info({ event: 'autopilot_shutdown' });
  }
}

module.exports = { Autopilot };
