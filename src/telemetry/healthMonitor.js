'use strict';

const { RingBuffer } = require('./ringBuffer');
const { HEALTH_STATES } = require('../shared/constants');
const logger = require('../shared/logger');

/**
 * HealthMonitor — Tracks system health using latency telemetry, event loop
 * lag measurement, and slope-based proactive degradation detection.
 *
 * Design decisions:
 *   1. Uses RingBuffer (O(1) memory) instead of sliding windows.
 *   2. Applies moving median smoothing on raw latency inputs to filter
 *      transient noise (GC pauses, cold starts, network blips).
 *   3. Enforces hysteresis cooldown on recovery transitions to prevent
 *      state "flapping" (rapid Degraded ↔ Healthy oscillation).
 *   4. Monitors Node.js event loop lag — a direct indicator of CPU
 *      starvation — as a secondary health signal.
 *
 * State machine:
 *   HEALTHY ──(slope > threshold OR p99 > degradedLatency)──► DEGRADED
 *   DEGRADED ──(p99 > criticalLatency)──────────────────────► CRITICAL
 *   CRITICAL ──(p99 < criticalLatency)──────────────────────► DEGRADED
 *   DEGRADED ──(cooldown elapsed AND p99 < degradedLatency)─► HEALTHY
 */
class HealthMonitor {
  /**
   * @param {Object} config — Configuration object from configLoader.
   * @param {number} config.ringBufferSize
   * @param {number} config.slopeThreshold
   * @param {number} config.criticalLatency
   * @param {number} config.degradedLatency
   * @param {number} config.hysteresisCooldownMs
   * @param {number} config.lagThresholdMs
   */
  constructor(config) {
    this._config = config;

    // Primary telemetry buffer for p99 / slope calculations
    this._latencyBuffer = new RingBuffer(config.ringBufferSize);

    // Small buffer for moving median smoothing (window of 5 raw samples)
    this._medianWindow = new RingBuffer(5);

    // Current system health state
    this._state = HEALTH_STATES.HEALTHY;

    // Timestamp when the system last entered DEGRADED state (for hysteresis)
    this._lastDegradedAt = 0;

    // Event loop lag tracking
    this._eventLoopLag = 0;
    this._lagTimer = null;

    // Snapshot values for external consumers (dashboard, scoring engine)
    this._p99 = 0;
    this._slope = 0;
  }

  /**
   * Current health state (HEALTHY | DEGRADED | CRITICAL).
   */
  get state() {
    return this._state;
  }

  /**
   * Latest computed p99 latency value (ms).
   */
  get p99() {
    return this._p99;
  }

  /**
   * Latest computed latency slope (ms/sample).
   * Positive = system degrading. Negative = recovering.
   */
  get slope() {
    return this._slope;
  }

  /**
   * Latest measured event loop lag (ms).
   */
  get eventLoopLag() {
    return this._eventLoopLag;
  }

  /**
   * Start the event loop lag monitor.
   * Measures the delta between expected and actual setTimeout callback timing.
   * Should be called once on application startup.
   */
  startLagMonitor() {
    if (this._lagTimer) {
      return; // already running
    }

    const interval = 500; // measure every 500ms
    const measureLag = () => {
      const start = Date.now();
      this._lagTimer = setTimeout(() => {
        this._eventLoopLag = Math.max(0, Date.now() - start - interval);
        measureLag(); // schedule next measurement
      }, interval);

      // Allow the process to exit even if timer is still running
      if (this._lagTimer.unref) {
        this._lagTimer.unref();
      }
    };

    measureLag();
  }

  /**
   * Stop the event loop lag monitor.
   */
  stopLagMonitor() {
    if (this._lagTimer) {
      clearTimeout(this._lagTimer);
      this._lagTimer = null;
    }
  }

  /**
   * Record a raw latency sample from a completed request.
   *
   * The sample is first smoothed through a moving median filter before
   * being pushed into the main ring buffer. This prevents a single
   * outlier (e.g., a GC pause) from triggering a false state transition.
   *
   * @param {number} latencyMs — Observed request latency in milliseconds.
   */
  recordLatency(latencyMs) {
    // Push raw value into the small median window
    this._medianWindow.push(latencyMs);

    // Only push the smoothed (median) value into the main buffer
    const smoothed = this._medianWindow.median();
    this._latencyBuffer.push(smoothed);

    // Recompute derived metrics
    this._p99 = this._latencyBuffer.percentile(99);
    this._slope = this._latencyBuffer.getSlope(
      Math.min(10, this._latencyBuffer.length - 1)
    );

    // Evaluate state transitions
    this._evaluateState();
  }

  /**
   * Evaluate whether the system should transition to a different health state.
   * Implements the full state machine with hysteresis.
   */
  _evaluateState() {
    const { slopeThreshold, criticalLatency, degradedLatency, hysteresisCooldownMs, lagThresholdMs } = this._config;
    const now = Date.now();
    const prevState = this._state;

    switch (this._state) {
      case HEALTH_STATES.HEALTHY:
        // Transition to DEGRADED if slope is accelerating, p99 is elevated,
        // or event loop lag exceeds threshold
        if (
          this._slope > slopeThreshold ||
          this._p99 > degradedLatency ||
          this._eventLoopLag > lagThresholdMs
        ) {
          this._state = HEALTH_STATES.DEGRADED;
          this._lastDegradedAt = now;
        }
        break;

      case HEALTH_STATES.DEGRADED:
        // Escalate to CRITICAL if p99 exceeds critical threshold
        if (this._p99 > criticalLatency) {
          this._state = HEALTH_STATES.CRITICAL;
        }
        // Recover to HEALTHY only after hysteresis cooldown has elapsed
        // AND latency/slope have both subsided
        else if (
          this._p99 < degradedLatency &&
          this._slope < slopeThreshold &&
          this._eventLoopLag < lagThresholdMs &&
          (now - this._lastDegradedAt) >= hysteresisCooldownMs
        ) {
          this._state = HEALTH_STATES.HEALTHY;
        }
        break;

      case HEALTH_STATES.CRITICAL:
        // Step back to DEGRADED (not directly to HEALTHY) when p99 drops
        if (this._p99 < criticalLatency) {
          this._state = HEALTH_STATES.DEGRADED;
          this._lastDegradedAt = now; // reset cooldown timer
        }
        break;
    }

    // Log state transitions
    if (this._state !== prevState) {
      logger.info({
        event: 'health_state_transition',
        from: prevState,
        to: this._state,
        p99: this._p99.toFixed(2),
        slope: this._slope.toFixed(2),
        eventLoopLag: this._eventLoopLag,
      });
    }
  }

  /**
   * Return a snapshot of the current health telemetry.
   * Used by the Telemetry Streamer to broadcast to the dashboard.
   */
  getSnapshot() {
    return {
      state: this._state,
      p99: Math.round(this._p99 * 100) / 100,
      slope: Math.round(this._slope * 100) / 100,
      eventLoopLag: this._eventLoopLag,
      sampleCount: this._latencyBuffer.length,
      bufferCapacity: this._latencyBuffer.capacity,
    };
  }

  /**
   * Reset the monitor to its initial state. Useful for testing.
   */
  reset() {
    this._latencyBuffer.reset();
    this._medianWindow.reset();
    this._state = HEALTH_STATES.HEALTHY;
    this._lastDegradedAt = 0;
    this._eventLoopLag = 0;
    this._p99 = 0;
    this._slope = 0;
  }
}

module.exports = { HealthMonitor };
