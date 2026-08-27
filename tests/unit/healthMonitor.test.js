'use strict';

const { HealthMonitor } = require('../../src/telemetry/healthMonitor');
const { HEALTH_STATES } = require('../../src/shared/constants');

/**
 * Default test config with short hysteresis for fast test execution.
 */
function makeConfig(overrides = {}) {
  return {
    ringBufferSize: 100,
    slopeThreshold: 15,        // ms/sample
    criticalLatency: 200,      // ms
    degradedLatency: 100,      // ms
    hysteresisCooldownMs: 100, // 100ms for tests (not 10s)
    lagThresholdMs: 50,        // ms
    ...overrides,
  };
}

describe('HealthMonitor', () => {
  let monitor;

  beforeEach(() => {
    monitor = new HealthMonitor(makeConfig());
  });

  afterEach(() => {
    monitor.stopLagMonitor();
  });

  // ─── Initial State ───────────────────────────────────────
  describe('initial state', () => {
    it('should start in HEALTHY state', () => {
      expect(monitor.state).toBe(HEALTH_STATES.HEALTHY);
    });

    it('should have zero p99 and slope initially', () => {
      expect(monitor.p99).toBe(0);
      expect(monitor.slope).toBe(0);
    });

    it('should have zero event loop lag initially', () => {
      expect(monitor.eventLoopLag).toBe(0);
    });
  });

  // ─── HEALTHY → DEGRADED Transitions ─────────────────────
  describe('HEALTHY → DEGRADED transitions', () => {
    it('should transition when p99 exceeds degradedLatency', () => {
      // Push many high-latency samples to move the median above 100ms
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(120);
      }
      expect(monitor.state).toBe(HEALTH_STATES.DEGRADED);
    });

    it('should remain HEALTHY when latency is below threshold', () => {
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(50);
      }
      expect(monitor.state).toBe(HEALTH_STATES.HEALTHY);
    });

    it('should transition when slope exceeds threshold', () => {
      // Create accelerating latency pattern
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(10 + i * 20); // 10, 30, 50, 70, ... rapid increase
      }
      // With a steep slope exceeding 15 ms/sample, state should be DEGRADED or CRITICAL
      expect([HEALTH_STATES.DEGRADED, HEALTH_STATES.CRITICAL]).toContain(monitor.state);
    });
  });

  // ─── DEGRADED → CRITICAL Transitions ────────────────────
  describe('DEGRADED → CRITICAL transitions', () => {
    it('should escalate when p99 exceeds criticalLatency', () => {
      // First, enter DEGRADED
      for (let i = 0; i < 10; i++) {
        monitor.recordLatency(120);
      }
      expect(monitor.state).toBe(HEALTH_STATES.DEGRADED);

      // Then push latency above 200ms to enter CRITICAL
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(250);
      }
      expect(monitor.state).toBe(HEALTH_STATES.CRITICAL);
    });
  });

  // ─── CRITICAL → DEGRADED Recovery ───────────────────────
  describe('CRITICAL → DEGRADED recovery', () => {
    it('should step back to DEGRADED (not HEALTHY) when p99 drops below critical', () => {
      // Drive into CRITICAL
      for (let i = 0; i < 30; i++) {
        monitor.recordLatency(250);
      }
      expect(monitor.state).toBe(HEALTH_STATES.CRITICAL);

      // Push enough samples at 150ms to fully flush the ring buffer of old 250ms entries.
      // The ring buffer has 100 slots, so we need > 100 samples at the lower value
      // for p99 to drop below the critical threshold of 200ms.
      for (let i = 0; i < 120; i++) {
        monitor.recordLatency(150);
      }
      expect(monitor.state).toBe(HEALTH_STATES.DEGRADED);
    });
  });

  // ─── Hysteresis Cooldown ─────────────────────────────────
  describe('hysteresis cooldown', () => {
    it('should NOT recover from DEGRADED → HEALTHY before cooldown elapses', () => {
      // Enter DEGRADED
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(120);
      }
      expect(monitor.state).toBe(HEALTH_STATES.DEGRADED);

      // Immediately push healthy latency — should stay DEGRADED due to cooldown
      for (let i = 0; i < 5; i++) {
        monitor.recordLatency(20);
      }
      // Even though latency is now low, hysteresis should keep us DEGRADED
      // (100ms cooldown hasn't elapsed yet since these are synchronous calls)
      expect(monitor.state).toBe(HEALTH_STATES.DEGRADED);
    });

    it('should recover from DEGRADED → HEALTHY after cooldown elapses', (done) => {
      // Enter DEGRADED
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(120);
      }
      expect(monitor.state).toBe(HEALTH_STATES.DEGRADED);

      // Wait for hysteresis cooldown (100ms in test config)
      setTimeout(() => {
        // Push enough healthy latencies to flush the ring buffer.
        // We need > 100 samples at low latency to move p99 below 100ms (degradedLatency).
        for (let i = 0; i < 120; i++) {
          monitor.recordLatency(20);
        }
        expect(monitor.state).toBe(HEALTH_STATES.HEALTHY);
        done();
      }, 150);
    }, 10000); // extended timeout for async test
  });

  // ─── Median Smoothing ───────────────────────────────────
  describe('median smoothing', () => {
    it('should absorb a single latency spike without state transition', () => {
      // Establish healthy baseline
      for (let i = 0; i < 20; i++) {
        monitor.recordLatency(30);
      }
      expect(monitor.state).toBe(HEALTH_STATES.HEALTHY);

      // Single extreme spike
      monitor.recordLatency(5000);

      // The median window (size 5) should absorb this: median of [30, 30, 30, 30, 5000] = 30
      // System should remain HEALTHY
      expect(monitor.state).toBe(HEALTH_STATES.HEALTHY);
    });
  });

  // ─── Snapshot ────────────────────────────────────────────
  describe('getSnapshot', () => {
    it('should return all telemetry fields', () => {
      monitor.recordLatency(50);
      const snap = monitor.getSnapshot();

      expect(snap).toHaveProperty('state', HEALTH_STATES.HEALTHY);
      expect(snap).toHaveProperty('p99');
      expect(snap).toHaveProperty('slope');
      expect(snap).toHaveProperty('eventLoopLag');
      expect(snap).toHaveProperty('sampleCount');
      expect(snap).toHaveProperty('bufferCapacity', 100);
      expect(typeof snap.p99).toBe('number');
    });
  });

  // ─── Reset ───────────────────────────────────────────────
  describe('reset', () => {
    it('should restore monitor to initial state', () => {
      // Drive into CRITICAL
      for (let i = 0; i < 30; i++) {
        monitor.recordLatency(300);
      }
      expect(monitor.state).toBe(HEALTH_STATES.CRITICAL);

      monitor.reset();

      expect(monitor.state).toBe(HEALTH_STATES.HEALTHY);
      expect(monitor.p99).toBe(0);
      expect(monitor.slope).toBe(0);
    });
  });
});
