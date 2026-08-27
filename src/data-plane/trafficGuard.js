'use strict';

const { HealthMonitor } = require('../telemetry/healthMonitor');
const { ScoringEngine } = require('../scoring/scoringEngine');
const { TokenParser } = require('./tokenParser');
const { AuditLane } = require('./auditLane');
const { AdmissionController } = require('./admissionController');
const { TASK_CRITICALITY, HEALTH_STATES } = require('../shared/constants');
const logger = require('../shared/logger');

// Endpoint whitelist — derived from known criticality entries.
// Any request to an unknown endpoint is instantly 404'd to prevent
// OOM attacks that could fill the EMA tracker with garbage keys.
const VALID_ENDPOINTS = new Set(Object.keys(TASK_CRITICALITY));

/**
 * TrafficGuard — The core Express middleware that gates every incoming request.
 *
 * Request flow:
 *
 *   Incoming Request
 *        │
 *        ▼
 *   [1] Parse token ──── missing/malformed ──────────────────────► Audit Lane
 *        │                                                              │
 *        │ valid token                               admitted ◄─────────┤
 *        ▼                                                    rejected ─► 429/503
 *   [2] Health State === HEALTHY?
 *        │ YES ─────────────────────────────────────────────────► next() (Early Exit)
 *        │ NO (DEGRADED or CRITICAL)
 *        ▼
 *   [3] Compute priority score
 *        │
 *        ▼
 *   [4] Score ≥ threshold? ────────────────────────────────────► next() (ALLOW)
 *        │ NO
 *        ▼
 *   [5] SHED ─────────────────────────────────────────────────► 429 Too Many Requests
 *
 *   [After response]
 *   [6] Record latency → HealthMonitor → update state
 *   [7] Record endpoint cost → ScoringEngine EMA
 *
 * Key design properties:
 *   - O(1) overhead on HEALTHY state (Early Exit — no scoring, no EMA update on admission)
 *   - Non-blocking: latency recording happens in response finish callback
 *   - Decoupled components: each module is independently testable
 */
class TrafficGuard {
  /**
   * @param {Object} config — Loaded configuration from configLoader
   */
  constructor(config) {
    this._config = config;

    // Core components — each independently testable
    this._healthMonitor = new HealthMonitor(config);
    this._scoringEngine = new ScoringEngine(config);
    this._tokenParser = new TokenParser({ checkExpiry: config.checkTokenExpiry || false });
    this._auditLane = new AuditLane(config);
    this._admissionController = new AdmissionController(config);

    // Optional: injected Autopilot instance (set via setAutopilotInstance)
    this._autopilot = null;

    // Start event loop lag monitoring
    this._healthMonitor.startLagMonitor();

    logger.info({
      event: 'traffic_guard_initialized',
      shedThreshold: config.shedThreshold,
      degradedLatency: config.degradedLatency,
      criticalLatency: config.criticalLatency,
    });
  }

  /**
   * The Express middleware function.
   * Attach with: app.use(trafficGuard.middleware())
   *
   * @returns {Function} Express middleware (req, res, next)
   */
  middleware() {
    return (req, res, next) => {
      const startTime = Date.now();
      const healthState = this._healthMonitor.state;
      const endpoint = req.path;
      const ip = req.ip || req.socket.remoteAddress || 'unknown';

      // ── Step -1: Endpoint Whitelist Gate (OOM Prevention) ────────────────
      // If the endpoint isn't in our known set, reject immediately with 404.
      // This prevents attackers from spamming random URLs to fill the EMA
      // tracker map with garbage keys, causing an out-of-memory crash.
      if (!VALID_ENDPOINTS.has(endpoint)) {
        res.status(404).json({ error: 'not_found', message: 'Unknown endpoint' });
        return;
      }

      // ── Step 0: Fast Fail Gate (O(1) early-exit) ─────────────────────────
      // When the system is CRITICAL and the request has no auth token,
      // drop it INSTANTLY — no token parsing, no scoring math, no audit check.
      // This is a single boolean comparison, saving CPU during extreme DDoS.
      if (healthState === 'CRITICAL' && !req.headers['authorization']) {
        this._admissionController.sendFastFail(res);
        return;
      }

      // ── Step 1: Parse JWT token ──────────────────────────────────────────
      // We always parse when an Authorization header is present, even in CRITICAL
      // state. Parsing a JWT payload is O(1) base64 decode — cheap. What matters
      // is that authenticated (premium) users still receive their priority score
      // and can reach /checkout even when the system is CRITICAL.
      // Unauthenticated requests (no header) are blocked by Audit Lane in CRITICAL.
      let user = null;
      let tokenError = false;

      try {
        user = this._tokenParser.parse(req.headers['authorization']);
      } catch (err) {
        tokenError = true;
        logger.warn({ event: 'token_parse_error', error: err.message, endpoint });
      }

      const hasValidToken = (user !== null && !tokenError);

      // ── Step 2: Route unauthenticated traffic to Audit Lane ──────────────
      if (!hasValidToken) {
        const auditResult = this._auditLane.check(ip, endpoint, healthState);
        if (!auditResult.admitted) {
          this._admissionController.sendAuditRejection(
            res,
            auditResult.reason,
            auditResult.statusCode
          );
          return;
        }
        // Admitted through audit lane — allow without scoring
        // Still record latency after response for telemetry accuracy
        this._attachLatencyRecorder(req, res, startTime, endpoint);
        next();
        return;
      }

      // ── Step 3 & 4: Score and make admission decision ────────────────────
      const userTier = user ? user.tier : 'guest';
      const decision = this._scoringEngine.evaluate(
        healthState,
        userTier,
        endpoint,
        hasValidToken
      );

      // Attach telemetry recorder regardless of decision (fires on response finish)
      this._attachLatencyRecorder(req, res, startTime, endpoint);

      // ── Step 5: Act on decision ──────────────────────────────────────────
      const allowed = this._admissionController.admit(decision, healthState, res, next);

      if (allowed) {
        logger.debug({
          event: 'request_allowed',
          endpoint,
          userTier,
          score: decision.score,
          state: healthState,
        });
      }
    };
  }

  /**
   * Attach a 'finish' listener to the response to record latency and cost
   * AFTER the response is sent. This is non-blocking — doesn't delay the
   * response to the client.
   *
   * @param {Object} req — Express request
   * @param {Object} res — Express response
   * @param {number} startTime — ms timestamp when request arrived
   * @param {string} endpoint — request path
   */
  _attachLatencyRecorder(req, res, startTime, endpoint) {
    res.on('finish', () => {
      const latencyMs = Date.now() - startTime;

      // Feed latency into Health Monitor (updates p99, slope, state)
      this._healthMonitor.recordLatency(latencyMs);

      // Feed latency into Scoring Engine EMA (updates endpoint cost)
      this._scoringEngine.recordRequestCost(endpoint, latencyMs);

      logger.debug({
        event: 'request_complete',
        endpoint,
        latencyMs,
        statusCode: res.statusCode,
        healthState: this._healthMonitor.state,
      });
    });
  }

  /**
   * Allow external components (e.g., Policy Orchestrator) to hot-reload
   * scoring weights and user tier definitions at runtime.
   *
   * @param {Object} policy — Policy update payload
   * @param {Object} [policy.weights] — New scoring weights
   * @param {number} [policy.shedThreshold] — New shed threshold
   * @param {Object} [policy.userTiers] — New user tier map
   * @param {string} [policy.defaultUserTier] — New default tier
   */
  applyPolicyUpdate(policy) {
    if (policy.weights) {
      this._scoringEngine.updateWeights(policy.weights);
    }
    if (policy.shedThreshold !== undefined) {
      this._scoringEngine.updateShedThreshold(policy.shedThreshold);
    }
    if (policy.userTiers) {
      this._scoringEngine.updateUserTiers(policy.userTiers);
    }
    if (policy.defaultUserTier) {
      this._scoringEngine.updateDefaultUserTier(policy.defaultUserTier);
    }

    logger.info({ event: 'policy_applied', policy });
  }

  /**
   * Return a combined telemetry snapshot from all sub-components.
   * Used by the Telemetry Streamer (Day 4) to broadcast to the dashboard.
   */
  getSnapshot() {
    return {
      health: this._healthMonitor.getSnapshot(),
      scoring: this._scoringEngine.getSnapshot(),
      admission: this._admissionController.getSnapshot(),
      auditLane: this._auditLane.getSnapshot(),
    };
  }

  /**
   * Expose sub-components for testing.
   */
  get healthMonitor() { return this._healthMonitor; }
  get scoringEngine() { return this._scoringEngine; }
  get auditLane() { return this._auditLane; }
  get admissionController() { return this._admissionController; }

  // ═══════════════════════════════════════════════════════════════
  // AUTOPILOT — Proxy to standalone Autopilot class (scoring/autopilot.js)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Inject the standalone Autopilot instance so TrafficGuard can proxy
   * getAutopilotSnapshot() for the metricsHandler.
   *
   * @param {Object} autopilot — Autopilot instance
   */
  setAutopilotInstance(autopilot) {
    this._autopilot = autopilot;
  }

  /**
   * Enable or disable the Autopilot via proxy.
   * @param {boolean} enabled
   */
  setAutopilot(enabled) {
    if (!this._autopilot) return;
    if (enabled) this._autopilot.enable();
    else this._autopilot.disable();
  }

  /**
   * Return the current Autopilot state for the admin API and dashboard.
   */
  getAutopilotSnapshot() {
    if (this._autopilot) return this._autopilot.getSnapshot();
    return {
      enabled: false,
      activeThreshold: this._scoringEngine.getShedThreshold(),
      baselineThreshold: this._config.shedThreshold || 0.3,
      adjustmentCount: 0,
      lastAction: 'idle',
    };
  }

  /**
   * Graceful shutdown — stop background timers.
   */
  shutdown() {
    this._healthMonitor.stopLagMonitor();
    if (this._autopilot) this._autopilot.shutdown();
    logger.info({ event: 'traffic_guard_shutdown' });
  }
}

module.exports = { TrafficGuard };
