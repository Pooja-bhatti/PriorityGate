'use strict';

const { EventEmitter } = require('events');
const { PolicyValidator } = require('./policyValidator');
const { getSafePolicy, mergePolicy } = require('./safePolicy');
const { CHANNELS } = require('../shared/constants');
const { PolicyValidationError } = require('../shared/errors');
const logger = require('../shared/logger');

/**
 * PolicyOrchestrator — The Control Plane core.
 *
 * Responsibilities:
 *   1. Maintain an in-memory policy cache (the "active policy")
 *   2. Load initial policy from Redis on startup (fail-open if Redis unavailable)
 *   3. Subscribe to Redis Pub/Sub for real-time policy hot-reload across instances
 *   4. Broadcast telemetry snapshots from TrafficGuard to the cluster via Redis
 *   5. Provide the Admin API with getPolicy() / applyUpdate() / broadcastUpdate()
 *   6. Emit 'policy:update' events so TrafficGuard can react without polling
 *
 * Architecture:
 *
 *   Admin API (POST /admin/policy)
 *        │
 *        ▼
 *   PolicyValidator.validate()
 *        │ valid
 *        ▼
 *   PolicyOrchestrator.applyUpdate()
 *        ├── merges into in-memory cache
 *        ├── emits 'policy:update' (local instance updates TrafficGuard)
 *        └── Redis PUBLISH ats:policy:update (all OTHER instances receive it)
 *
 *   Redis SUBSCRIBE ats:policy:update
 *        │ (other instance published)
 *        ▼
 *   PolicyOrchestrator._handleRemoteUpdate()
 *        ├── validate (guard against invalid messages from the wire)
 *        ├── merges into in-memory cache
 *        └── emits 'policy:update' (local TrafficGuard updates)
 *
 * Fail-open design:
 *   If Redis is unreachable on startup, the orchestrator falls back to the
 *   SAFE_POLICY and logs a warning. The system operates in standalone mode
 *   (no cross-instance sync) until Redis is restored.
 */
class PolicyOrchestrator extends EventEmitter {
  /**
   * @param {Object} options
   * @param {Object} options.redisPublisher — ioredis client for PUBLISH operations
   * @param {Object} options.redisSubscriber — ioredis client for SUBSCRIBE (separate connection)
   * @param {Object} [options.initialPolicy] — Optional starting policy (overrides safe policy)
   */
  constructor({ redisPublisher, redisSubscriber, initialPolicy } = {}) {
    super();

    this._validator = new PolicyValidator();
    this._publisher = redisPublisher || null;
    this._subscriber = redisSubscriber || null;

    // Active in-memory policy — starts as the safe default
    this._policy = initialPolicy ? mergePolicy(getSafePolicy(), initialPolicy) : getSafePolicy();

    // Track whether Redis is connected
    this._redisAvailable = false;

    // Telemetry: count how many updates have been applied
    this._updateCount = 0;
    this._broadcastCount = 0;
    this._failedValidationCount = 0;

    logger.info({
      event: 'policy_orchestrator_initialized',
      redisConfigured: !!(redisPublisher && redisSubscriber),
      initialPolicy: this._policy,
    });
  }

  /**
   * Connect to Redis and subscribe to the policy update channel.
   * Call this after construction. If Redis is unavailable, logs a warning
   * and continues in standalone (no-sync) mode.
   *
   * @returns {Promise<void>}
   */
  async connect() {
    if (!this._subscriber || !this._publisher) {
      logger.warn({
        event: 'policy_orchestrator_no_redis',
        message: 'No Redis clients provided — running in standalone mode (no cluster sync)',
      });
      return;
    }

    try {
      // Test publisher connectivity
      await this._publisher.ping();
      this._redisAvailable = true;

      // Subscribe to policy updates from other instances
      await this._subscriber.subscribe(CHANNELS.POLICY_UPDATE);
      this._subscriber.on('message', (channel, message) => {
        if (channel === CHANNELS.POLICY_UPDATE) {
          this._handleRemoteUpdate(message);
        }
      });

      logger.info({
        event: 'policy_orchestrator_connected',
        channel: CHANNELS.POLICY_UPDATE,
      });
    } catch (err) {
      this._redisAvailable = false;
      logger.warn({
        event: 'policy_orchestrator_redis_unavailable',
        error: err.message,
        message: 'Falling back to standalone mode with safe policy',
      });
    }
  }

  /**
   * Get the current active policy (read-only snapshot).
   * Returns a deep clone so callers cannot mutate the internal cache.
   *
   * @returns {Object}
   */
  getPolicy() {
    return JSON.parse(JSON.stringify(this._policy));
  }

  /**
   * Apply a validated policy update to the in-memory cache and broadcast
   * to the cluster via Redis Pub/Sub.
   *
   * This is the main entry point for the Admin API.
   *
   * @param {Object} update — Raw policy update payload (will be validated internally)
   * @param {Object} [meta] — Optional metadata (source, operator) for audit logging
   * @returns {{ policy: Object, broadcasted: boolean }}
   * @throws {PolicyValidationError} if the update fails validation
   */
  async applyUpdate(update, meta = {}) {
    // Always validate before applying
    this._validator.validateOrThrow(update);

    // Merge update into current policy
    const newPolicy = mergePolicy(this._policy, update);
    this._policy = newPolicy;
    this._updateCount++;

    logger.info({
      event: 'policy_update_applied',
      update,
      newPolicy,
      source: meta.source || 'admin_api',
      operator: meta.operator || 'unknown',
    });

    // Emit locally so TrafficGuard (in same process) can react immediately
    this.emit('policy:update', newPolicy, update);

    // Broadcast to other cluster instances via Redis
    let broadcasted = false;
    if (this._redisAvailable && this._publisher) {
      try {
        const message = JSON.stringify({ update, meta, timestamp: Date.now() });
        await this._publisher.publish(CHANNELS.POLICY_UPDATE, message);
        this._broadcastCount++;
        broadcasted = true;

        logger.info({
          event: 'policy_broadcast_sent',
          channel: CHANNELS.POLICY_UPDATE,
          update,
        });
      } catch (err) {
        logger.warn({
          event: 'policy_broadcast_failed',
          error: err.message,
          message: 'Policy applied locally but NOT broadcast to cluster',
        });
      }
    }

    return { policy: this.getPolicy(), broadcasted };
  }

  /**
   * Broadcast a telemetry snapshot to the cluster via Redis Pub/Sub.
   * Called periodically by a health streamer to sync this instance's
   * health state across all nodes.
   *
   * @param {Object} snapshot — TrafficGuard.getSnapshot() output
   * @returns {Promise<void>}
   */
  async broadcastTelemetry(snapshot) {
    if (!this._redisAvailable || !this._publisher) {
      return; // no-op in standalone mode
    }

    try {
      const message = JSON.stringify({
        type: 'telemetry',
        snapshot,
        timestamp: Date.now(),
      });
      await this._publisher.publish(CHANNELS.TELEMETRY_SYNC, message);
    } catch (err) {
      logger.warn({ event: 'telemetry_broadcast_failed', error: err.message });
    }
  }

  /**
   * Handle a raw policy update message received from Redis Pub/Sub.
   * Validates before applying — protects against malformed messages.
   *
   * @param {string} rawMessage — JSON string from Redis
   * @private
   */
  _handleRemoteUpdate(rawMessage) {
    let parsed;
    try {
      parsed = JSON.parse(rawMessage);
    } catch (err) {
      logger.warn({
        event: 'policy_remote_message_parse_error',
        error: err.message,
        rawMessage,
      });
      return;
    }

    const update = parsed.update;
    if (!update) {
      logger.warn({ event: 'policy_remote_message_missing_update', parsed });
      return;
    }

    // Validate the remotely received update (defence in depth)
    const result = this._validator.validate(update);
    if (!result.valid) {
      this._failedValidationCount++;
      logger.warn({
        event: 'policy_remote_update_invalid',
        errors: result.errors,
        update,
      });
      return;
    }

    // Apply locally (do NOT re-broadcast — would create infinite loop)
    const newPolicy = mergePolicy(this._policy, update);
    this._policy = newPolicy;
    this._updateCount++;

    logger.info({
      event: 'policy_remote_update_applied',
      update,
      source: parsed.meta && parsed.meta.source ? parsed.meta.source : 'cluster_peer',
    });

    // Notify local TrafficGuard
    this.emit('policy:update', newPolicy, update);
  }

  /**
   * Reset the active policy back to the safe fallback.
   * Available via Admin API for emergency reset.
   *
   * @returns {Object} The safe policy that was restored.
   */
  resetToSafePolicy() {
    this._policy = getSafePolicy();
    this._updateCount++;
    logger.info({ event: 'policy_reset_to_safe', policy: this._policy });
    this.emit('policy:update', this._policy, {});
    return this.getPolicy();
  }

  /**
   * Return telemetry snapshot for the orchestrator itself.
   */
  getSnapshot() {
    return {
      redisAvailable: this._redisAvailable,
      updateCount: this._updateCount,
      broadcastCount: this._broadcastCount,
      failedValidationCount: this._failedValidationCount,
      activePolicy: this.getPolicy(),
    };
  }

  /**
   * Graceful shutdown — unsubscribe from Redis channel.
   * @returns {Promise<void>}
   */
  async shutdown() {
    if (this._subscriber && this._redisAvailable) {
      try {
        await this._subscriber.unsubscribe(CHANNELS.POLICY_UPDATE);
      } catch (_) { /* ignore on shutdown */ }
    }
    this.removeAllListeners();
    logger.info({ event: 'policy_orchestrator_shutdown' });
  }
}

module.exports = { PolicyOrchestrator };
