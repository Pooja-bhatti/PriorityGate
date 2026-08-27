'use strict';

const { PolicyValidationError } = require('../../shared/errors');
const logger = require('../../shared/logger');

/**
 * policyHandler — Handles admin REST API requests for policy management.
 *
 * Endpoints served:
 *   GET  /admin/policy          — Return current active policy
 *   POST /admin/policy          — Apply a policy update
 *   POST /admin/policy/reset    — Reset to safe fallback policy
 *
 * The handler does NOT talk to Redis directly — it delegates to the
 * PolicyOrchestrator which manages the Redis connection. This keeps
 * the HTTP layer clean and independently testable.
 */

/**
 * GET /admin/policy
 * Returns the current active policy snapshot.
 */
function getPolicy(orchestrator) {
  return (req, res) => {
    try {
      const snap = orchestrator.getSnapshot();
      res.json({
        policy: snap.activePolicy,
        meta: {
          redisAvailable: snap.redisAvailable,
          updateCount: snap.updateCount,
          broadcastCount: snap.broadcastCount,
        },
      });
    } catch (err) {
      logger.error({ event: 'admin_get_policy_error', error: err.message });
      res.status(500).json({ error: 'internal_error', message: err.message });
    }
  };
}

/**
 * POST /admin/policy
 * Apply a partial policy update. All fields are optional.
 * Invalid payloads are rejected with 400.
 *
 * Request body (JSON):
 *   {
 *     "shedThreshold": 0.4,
 *     "userTiers": { "premium": 1.0, "enterprise": 0.9, "standard": 0.5, "guest": 0.1 },
 *     "defaultUserTier": "guest",
 *     "weights": { "userTier": 0.5, "taskCriticality": 0.3, "endpointCost": 0.2 },
 *     "retryAfterSeconds": 5,
 *     "auditBandwidthLimit": 10
 *   }
 */
function updatePolicy(orchestrator) {
  return async (req, res) => {
    const update = req.body;
    const operator = req.headers['x-operator-id'] || 'anonymous';

    try {
      const result = await orchestrator.applyUpdate(update, {
        source: 'admin_api',
        operator,
      });

      res.json({
        message: 'Policy update applied successfully',
        broadcasted: result.broadcasted,
        policy: result.policy,
      });
    } catch (err) {
      if (err instanceof PolicyValidationError) {
        res.status(400).json({
          error: 'validation_failed',
          message: err.message,
          details: err.details,
        });
      } else {
        logger.error({ event: 'admin_update_policy_error', error: err.message });
        res.status(500).json({ error: 'internal_error', message: err.message });
      }
    }
  };
}

/**
 * POST /admin/policy/reset
 * Reset the active policy to the safe fallback. Emergency use only.
 */
function resetPolicy(orchestrator) {
  return (req, res) => {
    try {
      const policy = orchestrator.resetToSafePolicy();
      logger.warn({
        event: 'admin_policy_reset',
        operator: req.headers['x-operator-id'] || 'anonymous',
      });
      res.json({
        message: 'Policy reset to safe fallback',
        policy,
      });
    } catch (err) {
      logger.error({ event: 'admin_reset_policy_error', error: err.message });
      res.status(500).json({ error: 'internal_error', message: err.message });
    }
  };
}

module.exports = { getPolicy, updatePolicy, resetPolicy };
