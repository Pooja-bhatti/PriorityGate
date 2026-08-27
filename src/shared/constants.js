'use strict';

/**
 * Health states for the system. Transitions follow:
 *   HEALTHY → DEGRADED → CRITICAL
 * With hysteresis cooldown enforced on recovery transitions.
 */
const HEALTH_STATES = Object.freeze({
  HEALTHY: 'HEALTHY',
  DEGRADED: 'DEGRADED',
  CRITICAL: 'CRITICAL',
});

/**
 * Numeric values assigned to user tiers for priority scoring.
 * Higher value = higher priority during load shedding.
 */
const USER_TIERS = Object.freeze({
  PREMIUM: 1.0,
  STANDARD: 0.5,
  GUEST: 0.1,
});

/**
 * Criticality scores for known endpoint categories.
 * Revenue-critical endpoints receive highest scores.
 */
const TASK_CRITICALITY = Object.freeze({
  // Original endpoints (backward compatibility with tests)
  '/checkout': 1.0,
  '/payment': 1.0,
  '/search': 0.6,
  '/browse': 0.5,
  '/analytics': 0.1,
  '/metrics': 0.1,
  // Professional /api/v1/* endpoints (Traffic Simulator demo)
  '/api/v1/transactions': 1.0,
  '/api/v1/auth': 1.0,
  '/api/v1/query': 0.5,
  '/api/v1/telemetry': 0.1,
  '/api/v1/background-sync': 0.1,
});

/**
 * Default criticality assigned to unknown endpoints.
 */
const DEFAULT_TASK_CRITICALITY = 0.3;

/**
 * Redis Pub/Sub channel names used by the Control Plane.
 */
const CHANNELS = Object.freeze({
  POLICY_UPDATE: 'ats:policy:update',
  TELEMETRY_SYNC: 'ats:telemetry:sync',
});

/**
 * HTTP status codes returned by ATS admission decisions.
 */
const HTTP_STATUS = Object.freeze({
  OK: 200,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  TOO_MANY_REQUESTS: 429,
  SERVICE_UNAVAILABLE: 503,
});

module.exports = {
  HEALTH_STATES,
  USER_TIERS,
  TASK_CRITICALITY,
  DEFAULT_TASK_CRITICALITY,
  CHANNELS,
  HTTP_STATUS,
};
