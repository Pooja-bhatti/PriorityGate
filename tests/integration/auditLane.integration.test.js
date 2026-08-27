'use strict';

const { AuditLane } = require('../../src/data-plane/auditLane');
const { HEALTH_STATES, HTTP_STATUS } = require('../../src/shared/constants');

/**
 * AuditLane Integration Tests
 *
 * These tests exercise the Audit Lane as a complete unit — simulating
 * sequences of requests the way the middleware would drive it in production.
 *
 * Unlike unit tests that test individual methods in isolation, here we:
 *  - Simulate bursts and verify token-bucket depletion
 *  - Simulate health state transitions and verify policy changes
 *  - Verify telemetry snapshot accumulates correctly
 */
describe('AuditLane — Integration', () => {
  // ─── Baseline admission ──────────────────────────────────────
  describe('healthy state — token bucket admission', () => {
    it('should admit the first N requests within the rate limit', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 5 });

      // With a fresh bucket of 5 tokens, 5 sequential requests should all pass
      for (let i = 0; i < 5; i++) {
        const result = lane.check('1.2.3.4', '/browse', HEALTH_STATES.HEALTHY);
        expect(result.admitted).toBe(true);
        expect(result.statusCode).toBe(HTTP_STATUS.OK);
      }
    });

    it('should reject the (N+1)th request when bucket is empty', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 3 });

      // Drain 3 tokens
      lane.check('1.2.3.4', '/browse', HEALTH_STATES.HEALTHY);
      lane.check('1.2.3.4', '/browse', HEALTH_STATES.HEALTHY);
      lane.check('1.2.3.4', '/browse', HEALTH_STATES.HEALTHY);

      // 4th request should be rejected
      const result = lane.check('1.2.3.4', '/browse', HEALTH_STATES.HEALTHY);
      expect(result.admitted).toBe(false);
      expect(result.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    });

    it('should reject with DEGRADED state same as HEALTHY (bucket still applies)', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 2 });
      lane.check('1.2.3.4', '/search', HEALTH_STATES.DEGRADED);
      lane.check('1.2.3.4', '/search', HEALTH_STATES.DEGRADED);

      const result = lane.check('1.2.3.4', '/search', HEALTH_STATES.DEGRADED);
      expect(result.admitted).toBe(false);
      expect(result.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    });
  });

  // ─── CRITICAL state lockout ──────────────────────────────────
  describe('CRITICAL state — full lockout', () => {
    it('should immediately reject ALL requests in CRITICAL state regardless of tokens', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 100 }); // plenty of tokens

      const result = lane.check('5.5.5.5', '/checkout', HEALTH_STATES.CRITICAL);
      expect(result.admitted).toBe(false);
      expect(result.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    });

    it('should return 503 (not 429) in CRITICAL state', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 100 });
      const result = lane.check('5.5.5.5', '/payment', HEALTH_STATES.CRITICAL);
      expect(result.statusCode).toBe(503);
    });

    it('should resume admitting after state returns to DEGRADED', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 5 });

      // CRITICAL — rejected
      const critResult = lane.check('2.2.2.2', '/browse', HEALTH_STATES.CRITICAL);
      expect(critResult.admitted).toBe(false);

      // Same lane, state recovers to DEGRADED — should admit again
      const degraResult = lane.check('2.2.2.2', '/browse', HEALTH_STATES.DEGRADED);
      expect(degraResult.admitted).toBe(true);
    });
  });

  // ─── Token bucket refill ─────────────────────────────────────
  describe('token bucket refill over time', () => {
    it('should refill tokens proportionally after time elapses', async () => {
      const lane = new AuditLane({ auditBandwidthLimit: 10 }); // 10 tokens/sec

      // Drain all tokens
      for (let i = 0; i < 10; i++) {
        lane.check('3.3.3.3', '/browse', HEALTH_STATES.HEALTHY);
      }

      // At t=0, bucket is empty
      expect(lane.check('3.3.3.3', '/browse', HEALTH_STATES.HEALTHY).admitted).toBe(false);

      // Wait 500ms — should have refilled ~5 tokens
      await new Promise(r => setTimeout(r, 500));

      // At least 1 request should be admitted
      const result = lane.check('3.3.3.3', '/browse', HEALTH_STATES.HEALTHY);
      expect(result.admitted).toBe(true);
    }, 2000);
  });

  // ─── Telemetry accumulation ──────────────────────────────────
  describe('getSnapshot — telemetry accuracy', () => {
    it('should track total and rejected counts correctly', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 2 });

      lane.check('1.1.1.1', '/browse', HEALTH_STATES.HEALTHY); // admitted
      lane.check('1.1.1.1', '/browse', HEALTH_STATES.HEALTHY); // admitted
      lane.check('1.1.1.1', '/browse', HEALTH_STATES.HEALTHY); // rejected (bucket empty)
      lane.check('1.1.1.1', '/browse', HEALTH_STATES.CRITICAL); // rejected (CRITICAL)

      const snap = lane.getSnapshot();
      expect(snap.requestCount).toBe(4);
      expect(snap.rejectedCount).toBe(2);
      expect(snap.rejectionRate).toBeCloseTo(50, 0);
    });

    it('should report 0% rejection rate when all requests are admitted', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 100 });
      lane.check('1.1.1.1', '/browse', HEALTH_STATES.HEALTHY);
      lane.check('1.1.1.1', '/browse', HEALTH_STATES.HEALTHY);

      const snap = lane.getSnapshot();
      expect(snap.rejectionRate).toBe(0);
    });

    it('should reset cleanly with reset()', () => {
      const lane = new AuditLane({ auditBandwidthLimit: 5 });
      lane.check('1.1.1.1', '/browse', HEALTH_STATES.HEALTHY);
      lane.reset();

      const snap = lane.getSnapshot();
      expect(snap.requestCount).toBe(0);
      expect(snap.rejectedCount).toBe(0);
      expect(snap.tokens).toBe(5);
    });
  });
});
