'use strict';

const express = require('express');
const http = require('http');
const { TrafficGuard } = require('../../src/data-plane/trafficGuard');
const { HEALTH_STATES } = require('../../src/shared/constants');

/**
 * Helper: build a minimal valid JWT with the given payload.
 */
function makeJWT(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fake_signature`;
}

/**
 * Helper: send an HTTP request to a local test server and resolve with the
 * response status code, headers, and parsed JSON body.
 *
 * @param {http.Server} server
 * @param {Object} options
 */
function request(server, { method = 'GET', path = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const address = server.address();
    const options = {
      hostname: '127.0.0.1',
      port: address.port,
      path,
      method,
      headers,
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(body); } catch (_) {}
        resolve({ statusCode: res.statusCode, headers: res.headers, body: parsed });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * TrafficGuard Integration Tests
 *
 * These tests spin up a real Express server with the TrafficGuard middleware
 * attached and exercise the full request pipeline end-to-end, verifying:
 *   - HEALTHY state: all requests pass through (early exit)
 *   - Unauthenticated requests route to Audit Lane
 *   - DEGRADED state: high-priority requests pass, low-priority are shed (429)
 *   - CRITICAL state: unauthenticated requests get 503
 *   - Policy hot-reload: changing the shed threshold takes effect immediately
 *   - Telemetry snapshot returns data from all sub-components
 */
describe('TrafficGuard — Integration', () => {
  let guard;
  let app;
  let server;

  const baseConfig = {
    // Health Monitor
    degradedLatency: 100,
    criticalLatency: 200,
    slopeThreshold: 15,
    ringBufferSize: 50,
    hysteresisCooldownMs: 100,     // short for tests
    lagThresholdMs: 50,
    alpha: 0.1,

    // Scoring
    shedThreshold: 0.3,
    weights: { userTier: 0.5, taskCriticality: 0.3, endpointCost: 0.2 },
    userTiers: { premium: 1.0, standard: 0.5, guest: 0.1 },
    defaultUserTier: 'guest',

    // Audit Lane
    auditBandwidthLimit: 5,
    retryAfterSeconds: 5,
  };

  beforeEach((done) => {
    guard = new TrafficGuard(baseConfig);

    app = express();
    app.use(guard.middleware());
    app.get('/checkout', (req, res) => res.json({ ok: true, path: '/checkout' }));
    app.get('/analytics', (req, res) => res.json({ ok: true, path: '/analytics' }));
    app.get('/search', (req, res) => res.json({ ok: true, path: '/search' }));

    server = app.listen(0, '127.0.0.1', done); // port 0 = random free port
  });

  afterEach((done) => {
    guard.shutdown();
    server.close(done);
  });

  // ─── HEALTHY state — Early Exit ──────────────────────────────
  describe('HEALTHY state (early exit)', () => {
    it('should pass all authenticated requests through without scoring', async () => {
      const token = makeJWT({ sub: 'user_1', tier: 'guest' }); // even guest passes in HEALTHY
      const res = await request(server, {
        path: '/analytics',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.ok).toBe(true);
    });

    it('should pass unauthenticated requests through Audit Lane in HEALTHY state', async () => {
      // No Authorization header — should still be admitted (audit lane has capacity)
      const res = await request(server, { path: '/search' });
      expect(res.statusCode).toBe(200);
    });
  });

  // ─── DEGRADED state — scoring & shedding ────────────────────
  describe('DEGRADED state — priority scoring', () => {
    beforeEach(() => {
      // Force DEGRADED by injecting latency above degradedLatency threshold
      // We simulate this by calling the HealthMonitor directly
      const hm = guard.healthMonitor;
      for (let i = 0; i < 30; i++) {
        hm.recordLatency(150); // > 100ms (degradedLatency)
      }
      expect(hm.state).toBe(HEALTH_STATES.DEGRADED);
    });

    it('should ALLOW premium user to /checkout (high score)', async () => {
      const token = makeJWT({ sub: 'user_premium', tier: 'premium' });
      const res = await request(server, {
        path: '/checkout',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
    });

    it('should SHED guest user to /analytics (low score → below shedThreshold)', async () => {
      const token = makeJWT({ sub: 'user_guest', tier: 'guest' });
      const res = await request(server, {
        path: '/analytics',
        headers: { authorization: `Bearer ${token}` },
      });
      // guest (0.1 * 0.5) + analytics (0.1 * 0.3) + cost (0 * 0.2) = 0.05 + 0.03 = 0.08 → below 0.3
      expect(res.statusCode).toBe(429);
      expect(res.body.error).toBe('load_shed');
      expect(res.headers['retry-after']).toBeDefined();
    });

    it('should include a Retry-After header on shed responses', async () => {
      const token = makeJWT({ sub: 'user_guest', tier: 'guest' });
      const res = await request(server, {
        path: '/analytics',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(429);
      expect(parseInt(res.headers['retry-after'], 10)).toBeGreaterThan(0);
    });
  });

  // ─── CRITICAL state — Audit Lane lockout ────────────────────
  describe('CRITICAL state — Audit Lane lockout', () => {
    beforeEach(() => {
      const hm = guard.healthMonitor;
      for (let i = 0; i < 30; i++) {
        hm.recordLatency(300); // > 200ms (criticalLatency)
      }
      expect(hm.state).toBe(HEALTH_STATES.CRITICAL);
    });

    it('should return 429 fast_fail for unauthenticated request in CRITICAL state', async () => {
      const res = await request(server, { path: '/checkout' }); // no token
      expect(res.statusCode).toBe(429);
      expect(res.body.error).toBe('fast_fail');
    });

    it('should still allow premium /checkout traffic through in CRITICAL state', async () => {
      const token = makeJWT({ sub: 'user_p', tier: 'premium' });
      const res = await request(server, {
        path: '/checkout',
        headers: { authorization: `Bearer ${token}` },
      });
      // premium + checkout score ≫ default threshold 0.3
      expect(res.statusCode).toBe(200);
    });
  });

  // ─── Policy hot-reload ───────────────────────────────────────
  describe('policy hot-reload via applyPolicyUpdate()', () => {
    beforeEach(() => {
      const hm = guard.healthMonitor;
      for (let i = 0; i < 30; i++) {
        hm.recordLatency(150);
      }
      expect(hm.state).toBe(HEALTH_STATES.DEGRADED);
    });

    it('should apply new shedThreshold immediately', async () => {
      // With default threshold 0.3, standard user on /search is allowed
      const token = makeJWT({ sub: 'u1', tier: 'standard' });
      const before = await request(server, {
        path: '/search',
        headers: { authorization: `Bearer ${token}` },
      });
      // standard (0.5*0.5) + search (0.6*0.3) = 0.25 + 0.18 = 0.43 → ALLOW at 0.3 threshold
      expect(before.statusCode).toBe(200);

      // Raise threshold to 0.9 — now almost everything gets shed
      guard.applyPolicyUpdate({ shedThreshold: 0.9 });

      const after = await request(server, {
        path: '/search',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(after.statusCode).toBe(429);
      expect(after.body.error).toBe('load_shed');
    });

    it('should apply new userTier weights immediately', async () => {
      // Elevate "standard" tier to 1.0 so it passes at high threshold
      guard.applyPolicyUpdate({
        userTiers: { premium: 1.0, standard: 1.0, guest: 0.1 },
        shedThreshold: 0.8, // still high
      });

      const token = makeJWT({ sub: 'u2', tier: 'standard' });
      const res = await request(server, {
        path: '/checkout',
        headers: { authorization: `Bearer ${token}` },
      });
      // standard(1.0*0.5) + checkout(1.0*0.3) = 0.5 + 0.3 = 0.8 → exactly 0.8 → ALLOW
      expect(res.statusCode).toBe(200);
    });
  });

  // ─── Telemetry snapshot ──────────────────────────────────────
  describe('getSnapshot()', () => {
    it('should return a combined snapshot from all sub-components', async () => {
      const token = makeJWT({ sub: 'u1', tier: 'premium' });
      await request(server, {
        path: '/checkout',
        headers: { authorization: `Bearer ${token}` },
      });

      const snap = guard.getSnapshot();
      expect(snap).toHaveProperty('health');
      expect(snap).toHaveProperty('scoring');
      expect(snap).toHaveProperty('admission');
      expect(snap).toHaveProperty('auditLane');
      expect(snap.health.state).toBeDefined();
      expect(snap.admission.total).toBeGreaterThanOrEqual(1);
    });
  });
});
