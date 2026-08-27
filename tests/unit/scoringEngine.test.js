'use strict';

const { ScoringEngine } = require('../../src/scoring/scoringEngine');
const { HEALTH_STATES } = require('../../src/shared/constants');

/**
 * Default test config matching the README specification.
 */
function makeConfig(overrides = {}) {
  return {
    weights: { userTier: 0.5, taskCriticality: 0.3, endpointCost: 0.2 },
    alpha: 0.1,
    costSampleRate: 1.0, // 100% sampling in tests for determinism
    shedThreshold: 0.3,
    ...overrides,
  };
}

describe('ScoringEngine', () => {
  let engine;

  beforeEach(() => {
    engine = new ScoringEngine(makeConfig());
  });

  // ─── User Tier Resolution ────────────────────────────────
  describe('resolveUserTier', () => {
    it('should resolve PREMIUM to 1.0', () => {
      expect(engine.resolveUserTier('PREMIUM')).toBe(1.0);
    });

    it('should resolve STANDARD to 0.5', () => {
      expect(engine.resolveUserTier('STANDARD')).toBe(0.5);
    });

    it('should resolve GUEST to 0.1', () => {
      expect(engine.resolveUserTier('GUEST')).toBe(0.1);
    });

    it('should be case-insensitive', () => {
      expect(engine.resolveUserTier('premium')).toBe(1.0);
      expect(engine.resolveUserTier('Standard')).toBe(0.5);
    });

    it('should default unknown tiers to GUEST (0.1)', () => {
      expect(engine.resolveUserTier('VIP')).toBe(0.1);
      expect(engine.resolveUserTier('')).toBe(0.1);
      expect(engine.resolveUserTier(null)).toBe(0.1);
      expect(engine.resolveUserTier(undefined)).toBe(0.1);
    });
  });

  // ─── Task Criticality Resolution ─────────────────────────
  describe('resolveTaskCriticality', () => {
    it('should resolve /checkout to 1.0', () => {
      expect(engine.resolveTaskCriticality('/checkout')).toBe(1.0);
    });

    it('should resolve /search to 0.6', () => {
      expect(engine.resolveTaskCriticality('/search')).toBe(0.6);
    });

    it('should resolve /analytics to 0.1', () => {
      expect(engine.resolveTaskCriticality('/analytics')).toBe(0.1);
    });

    it('should default unknown endpoints to 0.3', () => {
      expect(engine.resolveTaskCriticality('/unknown')).toBe(0.3);
      expect(engine.resolveTaskCriticality('/api/v2/stuff')).toBe(0.3);
    });
  });

  // ─── Priority Score Computation ──────────────────────────
  describe('computeScore', () => {
    it('should compute correct score for Premium + /checkout with no cost data', () => {
      // score = (0.5 * 1.0) + (0.3 * 1.0) - (0.2 * 0) = 0.8
      expect(engine.computeScore('PREMIUM', '/checkout')).toBe(0.8);
    });

    it('should compute correct score for Guest + /analytics', () => {
      // score = (0.5 * 0.1) + (0.3 * 0.1) - (0.2 * 0) = 0.08
      expect(engine.computeScore('GUEST', '/analytics')).toBe(0.08);
    });

    it('should compute correct score for Standard + /search', () => {
      // score = (0.5 * 0.5) + (0.3 * 0.6) - (0.2 * 0) = 0.43
      expect(engine.computeScore('STANDARD', '/search')).toBe(0.43);
    });

    it('should penalize high-cost endpoints via EMA', () => {
      // Seed cost data: /checkout is very expensive, /analytics is cheap
      for (let i = 0; i < 20; i++) {
        engine.recordRequestCost('/checkout', 500); // expensive
        engine.recordRequestCost('/analytics', 10); // cheap
      }

      const checkoutScore = engine.computeScore('PREMIUM', '/checkout');
      const analyticsScore = engine.computeScore('PREMIUM', '/analytics');

      // /checkout has higher base score (criticality=1.0) but should be
      // penalized by its high normalized cost
      // /analytics has low criticality but low cost
      // The important thing: cost reduces the checkout score
      expect(checkoutScore).toBeLessThan(0.8); // Would be 0.8 without cost penalty
    });
  });

  // ─── EMA Cost Tracking ──────────────────────────────────
  describe('EMA cost tracking', () => {
    it('should seed with first observation', () => {
      engine.recordRequestCost('/checkout', 50);
      expect(engine.costRegistry.getCost('/checkout')).toBe(50);
    });

    it('should apply EMA formula on subsequent observations', () => {
      // α = 0.1
      engine.recordRequestCost('/checkout', 100); // seed: 100
      engine.recordRequestCost('/checkout', 200); // EMA: 0.1*200 + 0.9*100 = 110
      expect(engine.costRegistry.getCost('/checkout')).toBeCloseTo(110, 5);
    });

    it('should converge toward new steady-state', () => {
      // Start at 100, then all observations become 200
      engine.recordRequestCost('/checkout', 100);
      for (let i = 0; i < 100; i++) {
        engine.recordRequestCost('/checkout', 200);
      }
      // After many iterations, EMA should converge close to 200
      expect(engine.costRegistry.getCost('/checkout')).toBeGreaterThan(195);
    });

    it('should be stable under brief spikes (α = 0.1)', () => {
      // Steady at 50ms, then one spike to 500ms
      for (let i = 0; i < 20; i++) {
        engine.recordRequestCost('/search', 50);
      }
      engine.recordRequestCost('/search', 500); // single spike
      // EMA should barely move: ~50 + 0.1*(500-50) = ~95
      const cost = engine.costRegistry.getCost('/search');
      expect(cost).toBeLessThan(100); // not dramatically affected by spike
      expect(cost).toBeGreaterThan(50);
    });
  });

  // ─── Admission Decisions (evaluate) ─────────────────────
  describe('evaluate', () => {
    it('should ALLOW all requests when HEALTHY (early exit)', () => {
      const result = engine.evaluate(HEALTH_STATES.HEALTHY, 'GUEST', '/analytics');
      expect(result.action).toBe('ALLOW');
      expect(result.score).toBe(1); // early exit returns score of 1
      expect(result.reason).toContain('early exit');
    });

    it('should route invalid tokens to AUDIT lane', () => {
      const result = engine.evaluate(HEALTH_STATES.DEGRADED, 'PREMIUM', '/checkout', false);
      expect(result.action).toBe('AUDIT');
      expect(result.score).toBe(0);
    });

    it('should ALLOW high-priority requests when DEGRADED', () => {
      // Premium + /checkout = 0.8, threshold = 0.3
      const result = engine.evaluate(HEALTH_STATES.DEGRADED, 'PREMIUM', '/checkout');
      expect(result.action).toBe('ALLOW');
      expect(result.score).toBe(0.8);
    });

    it('should SHED low-priority requests when DEGRADED', () => {
      // Guest + /analytics = 0.08, below threshold 0.3
      const result = engine.evaluate(HEALTH_STATES.DEGRADED, 'GUEST', '/analytics');
      expect(result.action).toBe('SHED');
      expect(result.score).toBe(0.08);
    });

    it('should shed more aggressively in CRITICAL state', () => {
      // Standard + /search = 0.43, normal threshold = 0.3 (would ALLOW)
      // Critical threshold = 0.3 * 1.5 = 0.45 (should SHED)
      const result = engine.evaluate(HEALTH_STATES.CRITICAL, 'STANDARD', '/search');
      expect(result.action).toBe('SHED');
    });

    it('should still ALLOW critical traffic even in CRITICAL state', () => {
      // Premium + /checkout = 0.8, critical threshold = 0.45
      const result = engine.evaluate(HEALTH_STATES.CRITICAL, 'PREMIUM', '/checkout');
      expect(result.action).toBe('ALLOW');
      expect(result.score).toBe(0.8);
    });
  });

  // ─── Weight Updates (Hot-Reload) ─────────────────────────
  describe('updateWeights', () => {
    it('should update weights and affect scoring', () => {
      const beforeScore = engine.computeScore('PREMIUM', '/checkout');

      engine.updateWeights({ userTier: 0.9 });

      const afterScore = engine.computeScore('PREMIUM', '/checkout');
      expect(afterScore).toBeGreaterThan(beforeScore);
    });

    it('should ignore undefined fields', () => {
      const beforeScore = engine.computeScore('PREMIUM', '/checkout');
      engine.updateWeights({});
      const afterScore = engine.computeScore('PREMIUM', '/checkout');
      expect(afterScore).toBe(beforeScore);
    });
  });

  // ─── Dynamic User Tiers (Hot-Reload) ──────────────────────
  describe('dynamic user tiers', () => {
    it('should allow custom user tiers mapping on construction', () => {
      const customConfig = makeConfig({
        userTiers: { gold: 1.0, silver: 0.6, bronze: 0.2 },
        defaultUserTier: 'bronze'
      });
      const customEngine = new ScoringEngine(customConfig);
      
      expect(customEngine.userTiers).toEqual({ gold: 1.0, silver: 0.6, bronze: 0.2 });
      expect(customEngine.defaultUserTier).toBe('bronze');
      expect(customEngine.resolveUserTier('gold')).toBe(1.0);
      expect(customEngine.resolveUserTier('silver')).toBe(0.6);
      expect(customEngine.resolveUserTier('bronze')).toBe(0.2);
      expect(customEngine.resolveUserTier('unknown')).toBe(0.2); // falls back to bronze
    });

    it('should allow hot-reloading user tiers and default tier', () => {
      expect(engine.resolveUserTier('vip')).toBe(0.1); // guest fallback initially
      
      engine.updateUserTiers({ vip: 0.9, basic: 0.4 });
      engine.updateDefaultUserTier('basic');

      expect(engine.userTiers).toEqual({ vip: 0.9, basic: 0.4 });
      expect(engine.defaultUserTier).toBe('basic');
      expect(engine.resolveUserTier('vip')).toBe(0.9);
      expect(engine.resolveUserTier('basic')).toBe(0.4);
      expect(engine.resolveUserTier('unknown')).toBe(0.4); // falls back to basic
    });
  });

  // ─── Snapshot ────────────────────────────────────────────
  describe('getSnapshot', () => {
    it('should return current weights and threshold', () => {
      const snap = engine.getSnapshot();
      expect(snap.weights).toEqual({ userTier: 0.5, taskCriticality: 0.3, endpointCost: 0.2 });
      expect(snap.shedThreshold).toBe(0.3);
      expect(snap.endpointCosts).toEqual({});
    });
  });
});
