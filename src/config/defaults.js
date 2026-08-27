'use strict';

/**
 * Default configuration values for ATS.
 * These are used when environment variables are not set.
 */
module.exports = Object.freeze({
  // ─── Server ──────────────────────────────────────────────
  port: 3000,

  // ─── Redis ───────────────────────────────────────────────
  redisUrl: 'redis://localhost:6379',

  // ─── EMA ─────────────────────────────────────────────────
  alpha: 0.1,

  // ─── Health Monitor ──────────────────────────────────────
  slopeThreshold: 15,             // ms/sample
  criticalLatency: 200,           // ms — absolute p99 threshold
  degradedLatency: 100,           // ms — absolute p99 threshold
  ringBufferSize: 100,            // sample count
  hysteresisCooldownMs: 10000,    // ms
  lagThresholdMs: 50,             // ms — event loop lag threshold

  // ─── Scoring ─────────────────────────────────────────────
  weights: {
    userTier: 0.5,
    taskCriticality: 0.3,
    endpointCost: 0.2,
  },
  shedThreshold: 0.3,            // priority score below this → shed
  userTiers: {
    premium: 1.0,
    standard: 0.5,
    guest: 0.1,
  },
  defaultUserTier: 'guest',

  // ─── Audit Lane ──────────────────────────────────────────
  auditBandwidthLimit: 10,        // req/s
  costSampleRate: 0.1,            // fraction of requests sampled

  // ─── Telemetry ───────────────────────────────────────────
  telemetryIntervalMs: 1000,      // broadcast interval
  telemetrySyncIntervalMs: 5000,  // cluster-wide sync interval
});
