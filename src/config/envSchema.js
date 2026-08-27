'use strict';

/**
 * Schema defining how environment variables map to configuration keys.
 * Each entry specifies the env var name, expected type, and optional
 * validation bounds. Used by configLoader to parse and validate.
 */
module.exports = [
  { key: 'port',                   env: 'PORT',                          type: 'int',    min: 1,    max: 65535 },
  { key: 'redisUrl',               env: 'REDIS_URL',                     type: 'string' },
  { key: 'alpha',                  env: 'ATS_ALPHA',                     type: 'float',  min: 0.01, max: 1.0 },
  { key: 'slopeThreshold',        env: 'ATS_SLOPE_THRESHOLD',           type: 'float',  min: 0 },
  { key: 'criticalLatency',       env: 'ATS_CRITICAL_LATENCY',          type: 'float',  min: 1 },
  { key: 'degradedLatency',       env: 'ATS_DEGRADED_LATENCY',          type: 'float',  min: 1 },
  { key: 'ringBufferSize',        env: 'ATS_RING_BUFFER_SIZE',          type: 'int',    min: 10,   max: 10000 },
  { key: 'hysteresisCooldownMs',  env: 'ATS_HYSTERESIS_COOLDOWN_MS',    type: 'int',    min: 0 },
  { key: 'lagThresholdMs',        env: 'ATS_LAG_THRESHOLD_MS',          type: 'float',  min: 1 },
  { key: 'weights.userTier',      env: 'ATS_WEIGHT_USER_TIER',          type: 'float',  min: 0,    max: 1.0 },
  { key: 'weights.taskCriticality', env: 'ATS_WEIGHT_TASK_CRITICALITY', type: 'float',  min: 0,    max: 1.0 },
  { key: 'weights.endpointCost',  env: 'ATS_WEIGHT_ENDPOINT_COST',      type: 'float',  min: 0,    max: 1.0 },
  { key: 'shedThreshold',         env: 'ATS_SHED_THRESHOLD',            type: 'float',  min: 0,    max: 1.0 },
  { key: 'userTiers',             env: 'ATS_USER_TIERS',                type: 'json' },
  { key: 'defaultUserTier',       env: 'ATS_DEFAULT_USER_TIER',          type: 'string' },
  { key: 'auditBandwidthLimit',   env: 'ATS_AUDIT_BANDWIDTH_LIMIT',     type: 'int',    min: 1 },
  { key: 'costSampleRate',        env: 'ATS_COST_SAMPLE_RATE',          type: 'float',  min: 0.01, max: 1.0 },
  { key: 'telemetryIntervalMs',   env: 'ATS_TELEMETRY_INTERVAL_MS',     type: 'int',    min: 100 },
  { key: 'telemetrySyncIntervalMs', env: 'ATS_TELEMETRY_SYNC_INTERVAL_MS', type: 'int', min: 1000 },
];
