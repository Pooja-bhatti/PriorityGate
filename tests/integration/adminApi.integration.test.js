'use strict';

const express = require('express');
const http = require('http');
const { createAdminRouter } = require('../../src/api/adminRouter');
const { PolicyOrchestrator } = require('../../src/control-plane/policyOrchestrator');
const { TrafficGuard } = require('../../src/data-plane/trafficGuard');
const { getSafePolicy } = require('../../src/control-plane/safePolicy');

const ADMIN_KEY = 'test-admin-key-12345';

/**
 * Helper: make an HTTP request to the test server.
 */
function request(server, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const options = {
      hostname: '127.0.0.1',
      port: address.port,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(data); } catch (_) {}
        resolve({ statusCode: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);

    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

describe('Admin API — Integration', () => {
  let guard;
  let orchestrator;
  let server;

  const guardConfig = {
    degradedLatency: 100,
    criticalLatency: 200,
    slopeThreshold: 15,
    ringBufferSize: 50,
    hysteresisCooldownMs: 100,
    lagThresholdMs: 50,
    alpha: 0.1,
    shedThreshold: 0.3,
    weights: { userTier: 0.5, taskCriticality: 0.3, endpointCost: 0.2 },
    userTiers: { premium: 1.0, standard: 0.5, guest: 0.1 },
    defaultUserTier: 'guest',
    auditBandwidthLimit: 5,
    retryAfterSeconds: 5,
  };

  beforeEach((done) => {
    guard = new TrafficGuard(guardConfig);
    orchestrator = new PolicyOrchestrator();

    // Wire orchestrator → trafficGuard (same as production startup would do)
    orchestrator.on('policy:update', (newPolicy, update) => {
      guard.applyPolicyUpdate(update);
    });

    const app = express();
    const adminRouter = createAdminRouter({
      trafficGuard: guard,
      orchestrator,
      config: { adminApiKey: ADMIN_KEY },
    });
    app.use('/admin', adminRouter);

    server = app.listen(0, '127.0.0.1', done);
  });

  afterEach((done) => {
    guard.shutdown();
    server.close(done);
  });

  // ─── GET /admin/health (no auth required) ───────────────────
  describe('GET /admin/health', () => {
    it('should return 200 and HEALTHY state without auth header', async () => {
      const res = await request(server, { path: '/admin/health' });
      expect(res.statusCode).toBe(200);
      expect(res.body.state).toBe('HEALTHY');
    });

    it('should return 503 when system is in CRITICAL state', async () => {
      // Force CRITICAL
      for (let i = 0; i < 30; i++) guard.healthMonitor.recordLatency(300);

      const res = await request(server, { path: '/admin/health' });
      expect(res.statusCode).toBe(503);
      expect(res.body.state).toBe('CRITICAL');
    });
  });

  // ─── Authentication ─────────────────────────────────────────
  describe('authentication (X-Admin-Key)', () => {
    it('should reject requests without X-Admin-Key with 401', async () => {
      const res = await request(server, { path: '/admin/metrics' });
      expect(res.statusCode).toBe(401);
      expect(res.body.error).toBe('unauthorized');
    });

    it('should reject requests with wrong key', async () => {
      const res = await request(server, {
        path: '/admin/metrics',
        headers: { 'x-admin-key': 'wrong-key' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('should allow requests with correct X-Admin-Key', async () => {
      const res = await request(server, {
        path: '/admin/metrics',
        headers: { 'x-admin-key': ADMIN_KEY },
      });
      expect(res.statusCode).toBe(200);
    });
  });

  // ─── GET /admin/metrics ─────────────────────────────────────
  describe('GET /admin/metrics', () => {
    it('should return all telemetry sections', async () => {
      const res = await request(server, {
        path: '/admin/metrics',
        headers: { 'x-admin-key': ADMIN_KEY },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty('health');
      expect(res.body).toHaveProperty('scoring');
      expect(res.body).toHaveProperty('admission');
      expect(res.body).toHaveProperty('auditLane');
      expect(res.body).toHaveProperty('timestamp');
    });
  });

  // ─── GET /admin/audit ───────────────────────────────────────
  describe('GET /admin/audit', () => {
    it('should return audit lane telemetry', async () => {
      const res = await request(server, {
        path: '/admin/audit',
        headers: { 'x-admin-key': ADMIN_KEY },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.auditLane).toHaveProperty('limit');
      expect(res.body.auditLane).toHaveProperty('tokens');
      expect(res.body.auditLane).toHaveProperty('rejectionRate');
    });
  });

  // ─── GET /admin/policy ──────────────────────────────────────
  describe('GET /admin/policy', () => {
    it('should return current policy and meta', async () => {
      const res = await request(server, {
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.policy.shedThreshold).toBe(getSafePolicy().shedThreshold);
      expect(res.body.meta).toHaveProperty('redisAvailable');
      expect(res.body.meta).toHaveProperty('updateCount');
    });
  });

  // ─── POST /admin/policy ─────────────────────────────────────
  describe('POST /admin/policy', () => {
    it('should apply a valid policy update and return updated policy', async () => {
      const res = await request(server, {
        method: 'POST',
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
        body: { shedThreshold: 0.6 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.policy.shedThreshold).toBe(0.6);
      expect(res.body.message).toMatch(/applied successfully/);
    });

    it('should reject invalid shedThreshold with 400', async () => {
      const res = await request(server, {
        method: 'POST',
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
        body: { shedThreshold: 5.0 },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe('validation_failed');
      expect(res.body.details.errors.length).toBeGreaterThan(0);
    });

    it('should reject invalid userTiers with 400', async () => {
      const res = await request(server, {
        method: 'POST',
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
        body: { userTiers: { vip: 2.0 } }, // > 1.0
      });
      expect(res.statusCode).toBe(400);
      expect(res.body.error).toBe('validation_failed');
    });

    it('should update userTiers and propagate to TrafficGuard in same process', async () => {
      // Force DEGRADED so scoring matters
      for (let i = 0; i < 30; i++) guard.healthMonitor.recordLatency(150);

      // Elevate "standard" to premium weight via Admin API
      await request(server, {
        method: 'POST',
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
        body: { userTiers: { premium: 1.0, standard: 1.0, guest: 0.1 } },
      });

      // Verify scoringEngine was updated (standard tier now = 1.0)
      const tierValue = guard.scoringEngine.resolveUserTier('standard');
      expect(tierValue).toBe(1.0);
    });

    it('should accept an empty body as a valid no-op update', async () => {
      const res = await request(server, {
        method: 'POST',
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
        body: {},
      });
      expect(res.statusCode).toBe(200);
    });

    it('should require auth for POST /admin/policy', async () => {
      const res = await request(server, {
        method: 'POST',
        path: '/admin/policy',
        body: { shedThreshold: 0.5 },
      });
      expect(res.statusCode).toBe(401);
    });
  });

  // ─── POST /admin/policy/reset ────────────────────────────────
  describe('POST /admin/policy/reset', () => {
    it('should reset policy to safe defaults after a custom update', async () => {
      // First apply a custom policy
      await request(server, {
        method: 'POST',
        path: '/admin/policy',
        headers: { 'x-admin-key': ADMIN_KEY },
        body: { shedThreshold: 0.9 },
      });

      // Then reset
      const res = await request(server, {
        method: 'POST',
        path: '/admin/policy/reset',
        headers: { 'x-admin-key': ADMIN_KEY },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.policy.shedThreshold).toBe(getSafePolicy().shedThreshold);
    });
  });
});
