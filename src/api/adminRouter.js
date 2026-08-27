'use strict';

const express = require('express');
const { adminAuth } = require('./middleware/adminAuth');
const { getPolicy, updatePolicy, resetPolicy } = require('./handlers/policyHandler');
const { getHealth } = require('./handlers/healthHandler');
const { getMetrics } = require('./handlers/metricsHandler');
const { getAuditSnapshot } = require('./handlers/auditHandler');

/**
 * createAdminRouter — Factory that creates the Admin REST API Express router.
 *
 * All routes are prefixed with /admin (applied by the caller when mounting).
 *
 * Route table:
 *
 *   GET  /admin/health              — Health state (no auth — for load balancers)
 *   GET  /admin/metrics             — Full telemetry snapshot (requires auth)
 *   GET  /admin/audit               — Audit Lane telemetry (requires auth)
 *   GET  /admin/policy              — Current active policy (requires auth)
 *   POST /admin/policy              — Apply policy update (requires auth)
 *   POST /admin/policy/reset        — Reset to safe fallback (requires auth)
 *
 * Authentication:
 *   All routes except GET /admin/health require the X-Admin-Key header.
 *   The health endpoint is intentionally open so load balancers (which
 *   don't carry auth headers) can use it as a readiness probe.
 *
 * @param {Object} deps
 * @param {Object} deps.trafficGuard — TrafficGuard instance
 * @param {Object} deps.orchestrator — PolicyOrchestrator instance
 * @param {Object} [deps.config] — Config for adminAuth (optional, defaults to process.env)
 * @returns {express.Router}
 */
function createAdminRouter({ trafficGuard, orchestrator, config = {} }) {
  const router = express.Router();

  // Apply JSON body parser only to this router
  router.use(express.json());

  // ── Unauthenticated routes ───────────────────────────────────
  // GET /admin/health — no auth (load balancer probe)
  router.get('/health', getHealth(trafficGuard));

  // ── Authenticated routes ─────────────────────────────────────
  const auth = adminAuth(config);

  // GET /admin/metrics
  router.get('/metrics', auth, getMetrics(trafficGuard, orchestrator));

  // GET /admin/audit
  router.get('/audit', auth, getAuditSnapshot(trafficGuard));

  // GET /admin/policy
  router.get('/policy', auth, getPolicy(orchestrator));

  // POST /admin/policy
  router.post('/policy', auth, updatePolicy(orchestrator));

  // POST /admin/policy/reset
  router.post('/policy/reset', auth, resetPolicy(orchestrator));

  // POST /admin/autopilot — Toggle the self-healing feedback loop
  router.post('/autopilot', auth, express.json(), (req, res) => {
    const enabled = !!req.body.enabled;
    trafficGuard.setAutopilot(enabled);
    res.json(trafficGuard.getAutopilotSnapshot());
  });

  // GET /admin/autopilot — Read current autopilot state
  router.get('/autopilot', auth, (req, res) => {
    res.json(trafficGuard.getAutopilotSnapshot());
  });

  return router;
}

module.exports = { createAdminRouter };
