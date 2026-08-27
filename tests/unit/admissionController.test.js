'use strict';

const { AdmissionController } = require('../../src/data-plane/admissionController');
const { HEALTH_STATES } = require('../../src/shared/constants');

/**
 * Helper: create a minimal mock Express response object.
 * Tracks which methods were called and with what arguments.
 */
function makeMockRes() {
  const res = {
    _status: null,
    _body: null,
    _headers: {},
    statusCode: null,
    status(code) {
      this._status = code;
      this.statusCode = code;
      return this;
    },
    set(key, value) {
      this._headers[key] = value;
      return this;
    },
    json(body) {
      this._body = body;
      return this;
    },
  };
  return res;
}

describe('AdmissionController', () => {
  let controller;

  beforeEach(() => {
    controller = new AdmissionController({ retryAfterSeconds: 5 });
  });

  // ─── ALLOW decisions ─────────────────────────────────────────
  describe('admit — ALLOW action', () => {
    it('should call next() and return true for ALLOW decision', () => {
      const next = jest.fn();
      const res = makeMockRes();
      const decision = { action: 'ALLOW', score: 0.8, reason: 'healthy' };

      const result = controller.admit(decision, HEALTH_STATES.HEALTHY, res, next);

      expect(result).toBe(true);
      expect(next).toHaveBeenCalledTimes(1);
      expect(res._status).toBeNull(); // no response sent
    });

    it('should increment allowed counter', () => {
      const next = jest.fn();
      const res = makeMockRes();
      controller.admit({ action: 'ALLOW', score: 1, reason: '' }, HEALTH_STATES.HEALTHY, res, next);
      expect(controller.getSnapshot().allowed).toBe(1);
    });
  });

  // ─── SHED decisions ──────────────────────────────────────────
  describe('admit — SHED action', () => {
    it('should send HTTP 429 and return false for SHED decision', () => {
      const next = jest.fn();
      const res = makeMockRes();
      const decision = { action: 'SHED', score: 0.08, reason: 'below threshold' };

      const result = controller.admit(decision, HEALTH_STATES.DEGRADED, res, next);

      expect(result).toBe(false);
      expect(next).not.toHaveBeenCalled();
      expect(res._status).toBe(429);
      expect(res._body.error).toBe('load_shed');
      expect(res._body.score).toBe(0.08);
      // Smart Backpressure: score=0.08 → baseWait≈14, plus 0-2s jitter
      expect(res._body.retryAfter).toBeGreaterThanOrEqual(13);
      expect(res._body.retryAfter).toBeLessThanOrEqual(16);
      expect(parseInt(res._headers['Retry-After'])).toBeGreaterThanOrEqual(13);
    });

    it('should include current health state in shed response body', () => {
      const res = makeMockRes();
      controller.admit(
        { action: 'SHED', score: 0.05, reason: '' },
        HEALTH_STATES.CRITICAL,
        res,
        jest.fn()
      );
      expect(res._body.state).toBe(HEALTH_STATES.CRITICAL);
    });

    it('should increment shed counter', () => {
      const res = makeMockRes();
      controller.admit({ action: 'SHED', score: 0.1, reason: '' }, HEALTH_STATES.DEGRADED, res, jest.fn());
      expect(controller.getSnapshot().shed).toBe(1);
    });
  });

  // ─── AUDIT decisions ─────────────────────────────────────────
  describe('admit — AUDIT action', () => {
    it('should NOT call next() for AUDIT decision and return false', () => {
      const next = jest.fn();
      const res = makeMockRes();
      const decision = { action: 'AUDIT', score: 0, reason: 'no token' };

      const result = controller.admit(decision, HEALTH_STATES.DEGRADED, res, next);

      expect(result).toBe(false);
      expect(next).not.toHaveBeenCalled();
    });

    it('should increment audited counter', () => {
      const res = makeMockRes();
      controller.admit({ action: 'AUDIT', score: 0, reason: '' }, HEALTH_STATES.HEALTHY, res, jest.fn());
      expect(controller.getSnapshot().audited).toBe(1);
    });
  });

  // ─── sendUnavailable ────────────────────────────────────────
  describe('sendUnavailable', () => {
    it('should send HTTP 503 with service_unavailable error body', () => {
      const res = makeMockRes();
      controller.sendUnavailable(res, 'System is overloaded');
      expect(res._status).toBe(503);
      expect(res._body.error).toBe('service_unavailable');
      expect(res._body.message).toBe('System is overloaded');
    });

    it('should use default message if none provided', () => {
      const res = makeMockRes();
      controller.sendUnavailable(res);
      expect(res._status).toBe(503);
      expect(res._body.message).toBeTruthy();
    });
  });

  // ─── sendAuditRejection ─────────────────────────────────────
  describe('sendAuditRejection', () => {
    it('should send HTTP 429 with Retry-After for rate-limited audit rejection', () => {
      const res = makeMockRes();
      controller.sendAuditRejection(res, 'Rate limit exceeded', 429);
      expect(res._status).toBe(429);
      // Smart Backpressure: unauthenticated (score=0) → baseWait=15 + 0-2s jitter
      expect(parseInt(res._headers['Retry-After'])).toBeGreaterThanOrEqual(15);
      expect(parseInt(res._headers['Retry-After'])).toBeLessThanOrEqual(17);
      expect(res._body.error).toBe('rate_limited');
    });

    it('should send HTTP 503 without Retry-After for critical rejection', () => {
      const res = makeMockRes();
      controller.sendAuditRejection(res, 'Service unavailable', 503);
      expect(res._status).toBe(503);
      expect(res._headers['Retry-After']).toBeUndefined();
      expect(res._body.error).toBe('service_unavailable');
    });
  });

  // ─── Telemetry snapshot ──────────────────────────────────────
  describe('getSnapshot', () => {
    it('should compute shed rate correctly', () => {
      const next = jest.fn();
      const res = () => makeMockRes();
      controller.admit({ action: 'ALLOW', score: 1, reason: '' }, HEALTH_STATES.HEALTHY, res(), next);
      controller.admit({ action: 'SHED', score: 0.1, reason: '' }, HEALTH_STATES.DEGRADED, res(), next);
      controller.admit({ action: 'SHED', score: 0.05, reason: '' }, HEALTH_STATES.DEGRADED, res(), next);

      const snap = controller.getSnapshot();
      expect(snap.total).toBe(3);
      expect(snap.shed).toBe(2);
      expect(snap.shedRate).toBeCloseTo(66.67, 1);
      expect(snap.allowRate).toBeCloseTo(33.33, 1);
    });
  });

  // ─── Reset ──────────────────────────────────────────────────
  describe('reset', () => {
    it('should zero all counters', () => {
      const next = jest.fn();
      const res = makeMockRes();
      controller.admit({ action: 'ALLOW', score: 1, reason: '' }, HEALTH_STATES.HEALTHY, res, next);
      controller.reset();

      const snap = controller.getSnapshot();
      expect(snap.total).toBe(0);
      expect(snap.allowed).toBe(0);
    });
  });
});
