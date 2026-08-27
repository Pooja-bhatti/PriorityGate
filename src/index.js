'use strict';

/**
 * index.js — Entry point for Adaptive Traffic Sentinel (ATS).
 *
 * Wires together:
 *   - Config loader (environment variables → frozen config object)
 *   - TrafficGuard (Express middleware — the Data Plane)
 *   - PolicyOrchestrator (Redis Pub/Sub — the Control Plane)
 *   - Admin REST API (6 endpoints)
 *   - TelemetryStreamer (SSE push to dashboard)
 *   - MetricsAggregator (unified snapshot collection)
 *
 * Start: npm start
 * Dev:   npm run dev  (auto-restart on file changes)
 */

const express = require('express');
const path = require('path');
const { loadConfig } = require('./config/configLoader');
const { TrafficGuard } = require('./data-plane/trafficGuard');
const { PolicyOrchestrator } = require('./control-plane/policyOrchestrator');
const { createAdminRouter } = require('./api/adminRouter');
const { MetricsAggregator } = require('./telemetry/metricsAggregator');
const { TelemetryStreamer } = require('./telemetry/telemetryStreamer');
const { Autopilot } = require('./scoring/autopilot');
const logger = require('./shared/logger');

// ── 1. Load Configuration ───────────────────────────────────────────

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(`❌ Configuration error: ${err.message}`);
  process.exit(1);
}

const PORT = process.env.PORT || config.port || 3000;

// ── 2. Create Express App ───────────────────────────────────────────

const app = express();

// ── 3. Initialize Data Plane (TrafficGuard) ─────────────────────────

const trafficGuard = new TrafficGuard(config);

// ── 4. Initialize Control Plane (PolicyOrchestrator) ────────────────

let redisPublisher = null;
let redisSubscriber = null;

// Redis is optional — ATS runs in standalone mode without it
const redisUrl = process.env.REDIS_URL || config.redisUrl;
if (redisUrl) {
  try {
    const Redis = require('ioredis');
    redisPublisher = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      lazyConnect: true,
      retryStrategy(times) {
        if (times > 5) return null; // stop retrying after 5 attempts
        return Math.min(times * 500, 3000);
      },
    });
    redisPublisher.on('error', (err) => {
      logger.debug({ event: 'redis_publisher_error', error: err.message });
    });

    redisSubscriber = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      lazyConnect: true,
      retryStrategy(times) {
        if (times > 5) return null;
        return Math.min(times * 500, 3000);
      },
    });
    redisSubscriber.on('error', (err) => {
      logger.debug({ event: 'redis_subscriber_error', error: err.message });
    });
  } catch (err) {
    logger.warn({ event: 'redis_init_failed', error: err.message });
  }
}

const orchestrator = new PolicyOrchestrator({
  redisPublisher,
  redisSubscriber,
});

// Wire policy updates from Control Plane → Data Plane
orchestrator.on('policy:update', (newPolicy) => {
  trafficGuard.applyPolicyUpdate(newPolicy);
  logger.info({ event: 'policy_applied_to_traffic_guard', shedThreshold: newPolicy.shedThreshold });
});

// ── 5. Initialize Autopilot (Self-Healing Thresholds) ───────────────

const autopilot = new Autopilot({
  healthMonitor: trafficGuard.healthMonitor,
  scoringEngine: trafficGuard.scoringEngine,
});

// Wire the autopilot into trafficGuard so it can proxy getAutopilotSnapshot()
trafficGuard.setAutopilotInstance(autopilot);

// When the policy updates the shedThreshold, update autopilot baseline
orchestrator.on('policy:update', (newPolicy) => {
  if (newPolicy.shedThreshold !== undefined) {
    autopilot.updateBaseline(newPolicy.shedThreshold);
  }
});

// ── 6. Initialize Telemetry ─────────────────────────────────────────

const metricsAggregator = new MetricsAggregator({
  healthMonitor: trafficGuard.healthMonitor,
  scoringEngine: trafficGuard.scoringEngine,
  admissionController: trafficGuard.admissionController,
  orchestrator,
  autopilot,
});

const telemetryStreamer = new TelemetryStreamer({
  metricsAggregator,
  intervalMs: config.telemetryIntervalMs || 1000,
});

// ── 7. Mount Middleware ─────────────────────────────────────────────

// Serve the landing page at root
app.use(express.static(path.join(__dirname, '..', 'public')));

// Explicit root route (fallback for deployed environments)
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Serve the dashboard as static files at /dashboard
app.use('/dashboard', express.static(path.join(__dirname, '..', 'dashboard')));

// Mount the Admin API at /admin
app.use('/admin', createAdminRouter({
  trafficGuard,
  orchestrator,
  config: { apiKey: process.env.ATS_ADMIN_API_KEY },
}));

// SSE telemetry stream endpoint
app.get('/admin/stream', (req, res) => telemetryStreamer.handleSSE(req, res));

// ── 7b. Simulator Latency Injection ─────────────────────────────────
// Used by the Traffic Simulator dashboard to inject artificial delays
// into demo routes, triggering real DEGRADED/CRITICAL state transitions.

global.artificialLatency = 0;
global.targetedLatency = {}; // per-endpoint latency overrides

app.post('/admin/simulate-latency', express.json(), (req, res) => {
  if (req.headers['x-admin-key'] !== process.env.ATS_ADMIN_API_KEY) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  global.artificialLatency = parseInt(req.body.latencyMs) || 0;
  global.targetedLatency = req.body.targeted || {};
  logger.info({
    event: 'latency_injection_updated',
    globalMs: global.artificialLatency,
    targeted: global.targetedLatency,
  });
  res.json({
    message: 'Latency injection updated',
    globalMs: global.artificialLatency,
    targeted: global.targetedLatency,
  });
});

// Mount TrafficGuard middleware on all other routes
app.use(trafficGuard.middleware());

// ── 8. Demo Routes ──────────────────────────────────────────────────
// Two sets of routes: original (for backward compatibility with tests)
// and professional /api/v1/* routes (for the Traffic Simulator demo).

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function getDelay(endpoint) {
  if (global.targetedLatency[endpoint]) return global.targetedLatency[endpoint];
  return global.artificialLatency || 0;
}

// ─── Original demo routes (kept for test compatibility) ─────────────

app.get('/checkout', async (_req, res) => {
  const d = getDelay('/checkout');
  if (d) await delay(d);
  res.json({ message: 'Checkout processed', timestamp: Date.now() });
});

app.get('/payment', async (_req, res) => {
  const d = getDelay('/payment');
  if (d) await delay(d);
  res.json({ message: 'Payment processed', timestamp: Date.now() });
});

app.get('/search', async (_req, res) => {
  const d = getDelay('/search');
  if (d) await delay(d);
  res.json({ message: 'Search results', results: [], timestamp: Date.now() });
});

app.get('/browse', async (_req, res) => {
  const d = getDelay('/browse');
  if (d) await delay(d);
  res.json({ message: 'Browse catalog', items: [], timestamp: Date.now() });
});

app.get('/analytics', async (_req, res) => {
  const d = getDelay('/analytics');
  if (d) await delay(d);
  res.json({ message: 'Analytics data', timestamp: Date.now() });
});

// ─── Professional /api/v1/* routes (Traffic Simulator) ──────────────

app.get('/api/v1/transactions', async (_req, res) => {
  const d = getDelay('/api/v1/transactions');
  if (d) await delay(d);
  res.json({ message: 'Transaction processed', id: 'txn_' + Date.now() });
});

app.get('/api/v1/auth', async (_req, res) => {
  const d = getDelay('/api/v1/auth');
  if (d) await delay(d);
  res.json({ message: 'Authentication verified', timestamp: Date.now() });
});

app.get('/api/v1/query', async (_req, res) => {
  const d = getDelay('/api/v1/query');
  if (d) await delay(d);
  res.json({ message: 'Query results', results: [], timestamp: Date.now() });
});

app.get('/api/v1/telemetry', async (_req, res) => {
  const d = getDelay('/api/v1/telemetry');
  if (d) await delay(d);
  res.json({ message: 'Telemetry ingested', timestamp: Date.now() });
});

app.get('/api/v1/background-sync', async (_req, res) => {
  const d = getDelay('/api/v1/background-sync');
  if (d) await delay(d);
  res.json({ message: 'Background sync complete', timestamp: Date.now() });
});

// ── 9. Start Server ─────────────────────────────────────────────────

async function start() {
  // Connect to Redis (fail-open if unavailable)
  try {
    await orchestrator.connect();
  } catch (err) {
    logger.warn({ event: 'redis_connect_failed', error: err.message });
  }

  // Start telemetry collection and streaming
  metricsAggregator.startAutoCollect();
  telemetryStreamer.start();

  // Start HTTP server
  const server = app.listen(PORT, () => {
    logger.info({
      event: 'server_started',
      port: PORT,
      nodeEnv: process.env.NODE_ENV || 'development',
      redisConfigured: !!(redisPublisher && redisSubscriber),
    });

    console.log('');
    console.log('  ⬢  PriorityGate — Intelligent Load Shedding');
    console.log('  ════════════════════════════════════════');
    console.log(`  Landing:   http://localhost:${PORT}`);
    console.log(`  Dashboard: http://localhost:${PORT}/dashboard/`);
    console.log(`  Health:    http://localhost:${PORT}/admin/health`);
    console.log(`  Redis:     ${redisUrl || 'not configured (standalone mode)'}`);
    console.log('  ════════════════════════════════════════');
    console.log('');
  });

  // ── Graceful Shutdown ───────────────────────────────────────────
  async function shutdown(signal) {
    logger.info({ event: 'shutdown_initiated', signal });
    console.log(`\n  ⏹  Received ${signal}, shutting down gracefully...`);

    telemetryStreamer.stop();
    metricsAggregator.shutdown();
    autopilot.shutdown();
    trafficGuard.shutdown();

    if (redisPublisher) {
      try { await redisPublisher.quit(); } catch { /* ignore */ }
    }
    if (redisSubscriber) {
      try { await redisSubscriber.quit(); } catch { /* ignore */ }
    }

    server.close(() => {
      logger.info({ event: 'server_stopped' });
      console.log('  ✅ Server stopped.\n');
      process.exit(0);
    });

    // Force exit after 5 seconds
    setTimeout(() => {
      console.error('  ⚠️  Forced exit after timeout');
      process.exit(1);
    }, 5000);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start();
